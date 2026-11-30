// People at a company, from its own website, with a work email for each:
// website crawl -> people (names, roles, LinkedIn, emails shown) -> the
// company's email pattern -> a waterfall per person (checks, Reacher, then
// paid lookups only if allowed). Every field records where it came from.
//
// Only business facts the company publishes are used. People found this way
// have no consent to be emailed; whoever stores them sets consent 'none'.

import type { BetterContactInput, BetterContactResult } from "./bettercontact";
import { describeHiring, type AtsBoard, type HiringSummary } from "./hiring";
import type { RegistryCompany, RegistryOutcome } from "./registry";
import { classifyEmail } from "./emails";
import { bySeniority, seniorityOf, splitName, type Seniority } from "./names";
import { hostOf, inferEmailPattern, patternsMatching, type InferredPattern } from "./pattern";
import type { ReacherVerdict } from "./reacher";
import type { ProfileMatch } from "./profile-search";
import type { WebsiteFacts } from "./types";

/** Personal mailbox providers: a small business often lists one of these as its address. */
const FREE_MAIL = /@(gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|mac|aol|proton|protonmail|gmx|zoho)\.[a-z.]{2,6}$/i;

const NAME_PART = /^[a-z][a-z']{1,19}$/;

/**
 * A person's name read from their address: "kevin@" -> "Kevin",
 * "jane.doe@" / "jane_doe@" / "jane-doe@" -> "Jane Doe". Null when the
 * address doesn't read as a name (digits, initials, one-letter parts).
 */
export function nameFromAddress(address: string): string | null {
  const local = address.split("@")[0]!.toLowerCase();
  if (classifyEmail(address) !== "personal" || /\d/.test(local)) return null;
  const parts = local.split(/[._-]/).filter(Boolean);
  if (!parts.length || parts.length > 2 || !parts.every((p) => NAME_PART.test(p))) return null;
  return parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(" ");
}
import { checkEmail, type EmailCheck, type MxRecord, type MxResolver } from "./verify";
import { EXTRA_GUESSES, findPersonEmail, type EmailFinding, type StepLog } from "./waterfall";
import { enrichFromWebsite } from "./website";

export type FoundPerson = {
  name: string;
  firstName: string;
  lastName: string | null;
  role: string | null;
  seniority: Seniority | null;
  linkedin: string | null;
  /** Where the LinkedIn link came from: the company's website, or a web search (a likely match). */
  linkedinSource?: "website" | "search";
  linkedinConfidence?: number;
  foundOn: string;
  /** Where the person came from: the company's website (default) or the Companies House register. */
  source?: "website" | "companies_house";
  /** For a director from Companies House: when they were appointed. */
  appointedOn?: string | null;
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
  /** Web searches used (LinkedIn lookups); they count against the workspace's monthly allowance. */
  searches?: number;
  /** The company's public job board: a summary, null when none was found, undefined when not checked (or it failed). */
  hiring?: HiringSummary | null;
  /** Facts from open registries (Wikidata, Companies House, SEC EDGAR); undefined when not looked up. */
  registry?: RegistryOutcome;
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
  /** Extra address checks for the whole company when its mail server refuses the common patterns (default 24). */
  maxExtraGuesses?: number;
  /** LinkedIn lookups by web search (see profile-search.ts); off when not given. */
  findProfile?: (person: { fullName: string; first: string; last: string | null }, company: { name: string | null; domain: string | null }) => Promise<ProfileMatch | null>;
  /** The company's LinkedIn page by web search, when its website doesn't link it. */
  findCompanyPage?: (company: { name: string | null; domain: string | null }) => Promise<string | null>;
  /** Most web searches this run may use. */
  searchBudget?: number;
  /** What it's doing, for the progress bar ("Reading their website", "page 3 of up to 8"). */
  onProgress?: (update: { stage: string; detail?: string; percent?: number }) => void;
  /** Reads the job boards the website links (free); off when not given. */
  findHiring?: (boards: AtsBoard[]) => Promise<HiringSummary | null>;
  /** Looks the company up in open registries (free); off when not given. */
  findFacts?: (company: RegistryCompany) => Promise<RegistryOutcome>;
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
  company: { name: string | null; website: string; domain?: string | null; country?: string | null; postcode?: string | null; city?: string | null },
  deps: EnrichCompanyDeps = {},
): Promise<CompanyEnrichment> {
  const now = deps.now ?? Date.now;
  const log: StepLog[] = [];
  const progress = (u: { stage: string; detail?: string; percent?: number }) => {
    try {
      deps.onProgress?.(u);
    } catch {
      // Progress is a nice-to-have; it never breaks enrichment.
    }
  };
  const site = (() => {
    try {
      return new URL(/^https?:/i.test(company.website) ? company.website : `https://${company.website}`).hostname.replace(/^www\./, "");
    } catch {
      return "their website";
    }
  })();
  progress({ stage: "Reading their website", detail: site, percent: 3 });
  const crawl =
    deps.crawl ??
    ((url: string) =>
      enrichFromWebsite(url, {
        fetch: deps.fetch,
        onPage: ({ url: page, pages, maxPages }) =>
          progress({ stage: "Reading their website", detail: `page ${pages} of up to ${maxPages}: ${page.replace(/^https?:\/\/(www\.)?/i, "")}`.slice(0, 150), percent: 3 + (pages / maxPages) * 32 }),
      }));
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

  // Free company-level lookups, side by side: the job board the site links, and open registries.
  const hiringStep = async (): Promise<HiringSummary | null | undefined> => {
    const boards = facts!.atsBoards ?? [];
    const t1 = now();
    if (!boards.length) {
      log.push({ source: "hiring", ok: false, fields: [], confidence: null, costCredits: 0, ms: 0, note: "No public job board linked from their website." });
      return null;
    }
    try {
      const h = await deps.findHiring!(boards);
      log.push({
        source: "hiring",
        ok: !!h,
        fields: h ? ["hiring"] : [],
        confidence: h ? 0.95 : null,
        costCredits: 0,
        ms: now() - t1,
        note: h ? describeHiring(h) : "The job board their website links is empty or gone.",
      });
      return h;
    } catch (e) {
      log.push({ source: "hiring", ok: false, fields: [], confidence: null, costCredits: 0, ms: now() - t1, error: e instanceof Error ? e.message.slice(0, 300) : "Couldn't read the job board" });
      return undefined;
    }
  };
  const [hiring, registry] = await Promise.all([
    deps.findHiring ? hiringStep() : Promise.resolve(undefined),
    deps.findFacts
      ? deps.findFacts({ name: company.name, domain, website: facts.url, country: company.country ?? null, postcode: company.postcode ?? null, city: company.city ?? null }).catch(() => undefined)
      : Promise.resolve(undefined),
  ]);
  if (registry) log.push(...registry.log);

  const mxCache = new Map<string, Promise<MxRecord[] | null | false>>();
  // The company's own address: a role address on its domain (info@, hello@), else a
  // free-mail address it lists (many small businesses use one), else a personal address
  // on its domain. Never a role address on another domain: that's usually the web designer's.
  const companyAddress =
    facts.emails.find((e) => e.kind === "generic" && atDomain(e.address))?.address ??
    facts.emails.find((e) => FREE_MAIL.test(e.address))?.address ??
    personal[0] ??
    null;
  const companyEmail = companyAddress ? { address: companyAddress, check: await checkEmail(companyAddress, { resolveMx: deps.resolveMx, mxCache }) } : null;

  // A personal address on the company's domain that no named person on the site matches
  // (kevin@acme.com) still belongs to someone: add them, named from the address.
  const matched = new Set<string>([...byName.values()].map((e) => e.toLowerCase()));
  for (const p of facts.people) if (p.email) matched.add(p.email.toLowerCase());
  const fromAddresses = personal
    .filter((a) => !matched.has(a.toLowerCase()))
    .map((a) => ({ address: a, name: nameFromAddress(a) }))
    .filter((x): x is { address: string; name: string } => !!x.name && !facts.people.some((p) => p.name.toLowerCase() === x.name!.toLowerCase()))
    .map((x) => ({ name: x.name, role: null, foundOn: facts.emails.find((e) => e.address === x.address)?.foundOn ?? facts.url, email: x.address, linkedin: null }));
  // Current directors on the Companies House register the website doesn't already list.
  const listed = new Set([...facts.people, ...fromAddresses].map((p) => splitName(p.name)?.display.toLowerCase() ?? p.name.toLowerCase()));
  const directors = (registry?.directors ?? [])
    .filter((d) => !listed.has(d.name.toLowerCase()))
    .map((d) => ({ name: d.name, role: d.role as string | null, foundOn: d.url, email: null as string | null, linkedin: null as string | null, source: "companies_house" as const, appointedOn: d.appointedOn }));

  let budget = deps.allowPaid ? (deps.budgetCredits ?? 0) : 0;
  let spent = 0;
  const people: FoundPerson[] = [];
  type Candidate = { name: string; role: string | null; foundOn: string; email: string | null; linkedin: string | null; source?: "website" | "companies_house"; appointedOn?: string | null };
  const sorted = ([...facts.people, ...fromAddresses, ...directors] as Candidate[]).sort(bySeniority).slice(0, deps.maxPeople ?? 15);
  progress({ stage: "Working out their email pattern", detail: pattern ? `${pattern.pattern}@${domain}` : `${sorted.length} ${sorted.length === 1 ? "person" : "people"} found`, percent: 40 });
  // A pattern the mail server accepted for one person (no pattern on the site) is tried first
  // for the rest; extra checks are capped per company so one server is never hammered.
  let learned: InferredPattern | null = null;
  let extraLeft = deps.maxExtraGuesses ?? 24;
  for (const [index, p] of sorted.entries()) {
    const name = splitName(p.name);
    if (!name) continue;
    progress({ stage: "Finding each person's email", detail: `${index + 1} of ${sorted.length}: ${name.display}`, percent: 42 + ((index + 1) / Math.max(1, sorted.length)) * 38 });
    const websiteEmail = (p.email && atDomain(p.email) ? p.email : null) ?? byName.get(p.name) ?? null;
    const r = await findPersonEmail(
      { name, fullName: name.display, websiteEmail, linkedin: p.linkedin, companyName: company.name, domain },
      {
        pattern: pattern ?? learned,
        maxExtraGuesses: Math.min(EXTRA_GUESSES, extraLeft),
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
    extraLeft = Math.max(0, extraLeft - r.extraTried);
    const accepted = r.email && r.email.source === "reacher" && r.email.pattern && (r.email.status === "valid" || (r.email.status === "risky" && r.email.catchAll === false));
    if (!pattern && accepted && (!learned || learned.pattern !== r.email!.pattern)) {
      learned = { pattern: r.email!.pattern!, confidence: r.email!.status === "valid" ? 0.85 : 0.6, examples: [r.email!.address], evidence: 1, conflicts: 0 };
    }
    people.push({
      name: name.display,
      firstName: name.first,
      lastName: name.last,
      role: p.role,
      seniority: seniorityOf(p.role),
      linkedin: p.linkedin,
      ...(p.linkedin ? { linkedinSource: "website" as const } : {}),
      foundOn: p.foundOn,
      ...(p.source === "companies_house" ? { source: "companies_house" as const, appointedOn: p.appointedOn ?? null } : {}),
      email: r.email,
      phone: r.phone,
      log: r.log,
      costCredits: r.costCredits,
    });
  }

  // LinkedIn by web search, for people the website didn't link (decision makers first), and
  // the company's own page if the website doesn't link one. Each search is logged; a failed
  // search stops the rest (a refused key or a rate limit won't fix itself mid-run).
  let searches = 0;
  let searchBudget = deps.searchBudget ?? 0;
  const companyRef = { name: company.name, domain };
  if (deps.findCompanyPage && searchBudget > 0 && !facts.socials.some((x) => x.network === "linkedin" && /\/company\//i.test(x.url))) {
    const t0 = now();
    searches++;
    searchBudget--;
    try {
      const page = await deps.findCompanyPage(companyRef);
      if (page) facts.socials.push({ network: "linkedin", url: page });
      log.push({ source: "web_search", ok: !!page, fields: page ? ["socials"] : [], confidence: page ? 0.7 : null, costCredits: 0, ms: now() - t0, note: page ? "Found the company's LinkedIn page by web search." : "No LinkedIn company page found." });
    } catch (e) {
      searchBudget = 0;
      log.push({ source: "web_search", ok: false, fields: [], confidence: null, costCredits: 0, ms: now() - t0, error: e instanceof Error ? e.message.slice(0, 300) : "Search failed" });
    }
  }
  if (deps.findProfile) {
    for (const [index, p] of people.entries()) {
      if (searchBudget <= 0) break;
      if (p.linkedin) continue;
      progress({ stage: "Looking up LinkedIn profiles", detail: `${p.name} (${index + 1} of ${people.length})`, percent: 82 + ((index + 1) / Math.max(1, people.length)) * 12 });
      const t0 = now();
      searches++;
      searchBudget--;
      try {
        const match = await deps.findProfile({ fullName: p.name, first: p.firstName, last: p.lastName }, companyRef);
        if (match) {
          p.linkedin = match.url;
          p.linkedinSource = "search";
          p.linkedinConfidence = match.confidence;
        }
        p.log.push({
          source: "web_search",
          ok: !!match,
          fields: match ? ["linkedin"] : [],
          confidence: match?.confidence ?? null,
          costCredits: 0,
          ms: now() - t0,
          note: match ? "Likely LinkedIn profile, found by web search. Check before use." : "No matching LinkedIn profile found.",
        });
      } catch (e) {
        searchBudget = 0;
        p.log.push({ source: "web_search", ok: false, fields: [], confidence: null, costCredits: 0, ms: now() - t0, error: e instanceof Error ? e.message.slice(0, 300) : "Search failed" });
      }
    }
  }
  return {
    facts,
    pattern,
    companyEmail,
    people,
    log,
    costCredits: spent,
    searches,
    ...(hiring !== undefined ? { hiring } : {}),
    ...(registry ? { registry } : {}),
  };
}
