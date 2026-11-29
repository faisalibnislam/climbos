// People at a company, from its own website, with a work email for each:
// website crawl -> people (names, roles, LinkedIn, emails shown) -> the
// company's email pattern -> a waterfall per person (checks, Reacher, then
// paid lookups only if allowed). Every field records where it came from.
//
// Only business facts the company publishes are used. People found this way
// have no consent to be emailed; whoever stores them sets consent 'none'.

import type { BetterContactInput, BetterContactResult } from "./bettercontact";
import { classifyEmail } from "./emails";
import { bySeniority, seniorityOf, splitName, type Seniority } from "./names";
import { hostOf, inferEmailPattern, patternsMatching, type InferredPattern } from "./pattern";
import type { ReacherVerdict } from "./reacher";
import type { WebsiteFacts } from "./types";
import { checkEmail, type EmailCheck, type MxRecord, type MxResolver } from "./verify";
import { findPersonEmail, type EmailFinding, type StepLog } from "./waterfall";
import { enrichFromWebsite } from "./website";

export type FoundPerson = {
  name: string;
  firstName: string;
  lastName: string | null;
  role: string | null;
  seniority: Seniority | null;
  linkedin: string | null;
  foundOn: string;
  email: EmailFinding | null;
  phone: string | null;
  /** The waterfall for this person's email. */
  log: StepLog[];
  costCredits: number;
};

export type CompanyEnrichment = {
  facts: WebsiteFacts | null;
  pattern: InferredPattern | null;
  /** The company's own published address (info@...), checked. */
  companyEmail: { address: string; check: EmailCheck } | null;
  people: FoundPerson[];
  /** Company-level steps (website crawl, pattern). People's steps are on each person. */
  log: StepLog[];
  costCredits: number;
};

export type EnrichCompanyDeps = {
  fetch?: typeof fetch;
  /** Swap the crawler (tests). Defaults to enrichFromWebsite. */
  crawl?: (url: string) => Promise<WebsiteFacts>;
  resolveMx?: MxResolver;
  reacher?: (email: string) => Promise<ReacherVerdict>;
  betterContact?: (input: BetterContactInput) => Promise<BetterContactResult>;
  allowPaid?: boolean;
  /** Paid credits this run may spend in total. */
  budgetCredits?: number;
  paidCostCredits?: number;
  /** People to look up emails for (decision makers first). */
  maxPeople?: number;
  now?: () => number;
};

/** Which person a published personal email belongs to, by name pattern. */
export function matchEmailToPerson(people: { name: string }[], emails: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const email of emails) {
    if (classifyEmail(email) === "generic") continue;
    const owners = people.filter((p) => {
      const n = splitName(p.name);
      return n && patternsMatching(n, email).length > 0;
    });
    if (owners.length === 1 && !out.has(owners[0]!.name)) out.set(owners[0]!.name, email);
  }
  return out;
}

export async function enrichCompanyPeople(
  company: { name: string | null; website: string; domain?: string | null },
  deps: EnrichCompanyDeps = {},
): Promise<CompanyEnrichment> {
  const now = deps.now ?? Date.now;
  const log: StepLog[] = [];
  const crawl = deps.crawl ?? ((url: string) => enrichFromWebsite(url, { fetch: deps.fetch }));
  const t0 = now();
  let facts: WebsiteFacts | null = null;
  try {
    facts = await crawl(company.website);
    log.push({
      source: "website",
      ok: true,
      fields: [
        ...(facts.emails.length ? ["email"] : []),
        ...(facts.phones.length ? ["phone"] : []),
        ...(facts.address ? ["address"] : []),
        ...(facts.people.length ? ["people"] : []),
        ...(facts.tech.length ? ["tech"] : []),
        ...(facts.socials.length ? ["socials"] : []),
      ],
      confidence: 0.9,
      costCredits: 0,
      ms: now() - t0,
      note: `${facts.people.length} people, ${facts.emails.length} emails, ${facts.phones.length} phones on the website.`,
    });
  } catch (e) {
    log.push({ source: "website", ok: false, fields: [], confidence: null, costCredits: 0, ms: now() - t0, error: e instanceof Error ? e.message.slice(0, 300) : "Couldn't read the website" });
    return { facts: null, pattern: null, companyEmail: null, people: [], log, costCredits: 0 };
  }

  const domain = hostOf(company.domain || new URL(facts.url).hostname);
  const atDomain = (e: string) => e.toLowerCase().endsWith(`@${domain}`);
  const personal = facts.emails.filter((e) => e.kind === "personal" && atDomain(e.address)).map((e) => e.address);
  const byName = matchEmailToPerson(facts.people, personal);
  const pairs = facts.people
    .map((p) => ({ name: p.name, email: (p.email && atDomain(p.email) ? p.email : null) ?? byName.get(p.name) ?? null }))
    .filter((p): p is { name: string; email: string } => !!p.email);
  const pattern = inferEmailPattern(pairs, domain, personal);
  log.push({
    source: "pattern",
    ok: !!pattern,
    fields: pattern ? ["email_pattern"] : [],
    confidence: pattern?.confidence ?? null,
    costCredits: 0,
    ms: 0,
    note: pattern ? `Addresses look like ${pattern.pattern}@${domain}.` : "Not enough named emails to tell the pattern.",
  });

  const mxCache = new Map<string, Promise<MxRecord[] | null | false>>();
  const generic = facts.emails.find((e) => e.kind === "generic")?.address ?? null;
  const companyEmail = generic ? { address: generic, check: await checkEmail(generic, { resolveMx: deps.resolveMx, mxCache }) } : null;

  let budget = deps.allowPaid ? (deps.budgetCredits ?? 0) : 0;
  let spent = 0;
  const people: FoundPerson[] = [];
  const sorted = [...facts.people].sort(bySeniority).slice(0, deps.maxPeople ?? 15);
  for (const p of sorted) {
    const name = splitName(p.name);
    if (!name) continue;
    const websiteEmail = (p.email && atDomain(p.email) ? p.email : null) ?? byName.get(p.name) ?? null;
    const r = await findPersonEmail(
      { name, fullName: name.display, websiteEmail, linkedin: p.linkedin, companyName: company.name, domain },
      {
        pattern,
        resolveMx: deps.resolveMx,
        mxCache,
        reacher: deps.reacher,
        betterContact: deps.betterContact,
        allowPaid: deps.allowPaid && budget > 0,
        budgetCredits: budget,
        paidCostCredits: deps.paidCostCredits,
      },
    );
    budget -= r.costCredits;
    spent += r.costCredits;
    people.push({
      name: name.display,
      firstName: name.first,
      lastName: name.last,
      role: p.role,
      seniority: seniorityOf(p.role),
      linkedin: p.linkedin,
      foundOn: p.foundOn,
      email: r.email,
      phone: r.phone,
      log: r.log,
      costCredits: r.costCredits,
    });
  }
  return { facts, pattern, companyEmail, people, log, costCredits: spent };
}
