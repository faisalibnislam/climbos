// People at a company, from its own website, with a work email for each:
// website crawl -> people (names, roles, LinkedIn, emails shown) -> the
// company's email pattern -> a waterfall per person (checks, Reacher, then
// paid lookups only if allowed). Every field records where it came from.
//
// Only business facts the company publishes are used. People found this way
// have no consent to be emailed; whoever stores them sets consent 'none'.

import type { BetterContactBatchOutcome, BetterContactInput, BetterContactRequest, BetterContactResult } from "./bettercontact";
import { describeHiring, summariseJobs, websiteBoard, type AtsBoard, type HiringSummary } from "./hiring";
import type { PageRenderer } from "./render";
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
import { EXTRA_GUESSES, betterFinding, findPersonEmail, type EmailFinding, type PersonEmailDeps, type StepLog } from "./waterfall";
import { enrichFromWebsite, type StackDetector } from "./website";
import { siteInfoFromFacts, type SiteInfo, type SourcesOutcome } from "./company-sources";
import { mergeDnsTech } from "./dns-tools";
import { mergeGithubTech } from "./github-org";
import { describeArchive, type ArchivedSite } from "./commoncrawl";
import { checkPhone, checkPhones, describePhoneCheck, phoneRegion, type PhoneType } from "./phones";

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
  /** Where the person came from: the company's website (default), the Companies House register, or a local model reading the website (stage 2b). */
  source?: "website" | "companies_house" | "gliner" | "qwen";
  /** How sure the local model was (people it found). */
  sourceConfidence?: number;
  /** The department the local title model gave a title the rules couldn't place, and how near its match was. */
  department?: string | null;
  titleConfidence?: number;
  /** For a director from Companies House: when they were appointed. */
  appointedOn?: string | null;
  email: EmailFinding | null;
  phone: string | null;
  /** The phone check (phones.ts) for a phone found for them: its display form and type, or invalid (kept, never shown as checked). */
  phoneCheck?: { valid: true; display: string; type: PhoneType | null } | { valid: false; reason: string };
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
  /** No website could be found: only what needs none (registries, known people) was enriched. */
  websiteNotFound?: boolean;
  /** The free public sources (DNS records, feeds, the Wayback Machine, crt.sh, government awards, GitHub, Hacker News): their signals and state for next time. */
  sources?: SourcesOutcome;
};

export type EnrichCompanyDeps = {
  fetch?: typeof fetch;
  /** Swap the crawler (tests). Defaults to enrichFromWebsite. */
  crawl?: (url: string) => Promise<WebsiteFacts>;
  resolveMx?: MxResolver;
  reacher?: (email: string) => Promise<ReacherVerdict>;
  /** Hunter's email finder (provider-reported), when the admin set a key; see findPersonEmail. */
  hunter?: PersonEmailDeps["hunter"];
  /** Hunter's verifier for addresses Reacher couldn't settle (catch-all or unknown); see findPersonEmail. */
  hunterVerify?: PersonEmailDeps["hunterVerify"];
  /** Tomba, Snov.io and People Data Labs after Hunter (1.1.02); see findPersonEmail. */
  emailProviders?: PersonEmailDeps["providers"];
  betterContact?: (input: BetterContactInput) => Promise<BetterContactResult>;
  /**
   * Paid lookups for many people at once (preferred over betterContact): every
   * person who still needs an email (or a phone, when enrichPhone) is
   * submitted together after the free steps, and polled together.
   */
  betterContactBatch?: (requests: BetterContactRequest[]) => Promise<BetterContactBatchOutcome>;
  /** Also look up phone numbers (paid, opt-in per workspace). */
  enrichPhone?: boolean;
  /** Credits one phone number found costs (default 10). */
  phoneCostCredits?: number;
  /** A browser for pages scripts build (see render.ts). */
  render?: PageRenderer | null;
  /** The shared technology detector (tools.ts detectStack). */
  detectStack?: StackDetector;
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
  /**
   * The local models (stage 2b, the Mac app): called right after the website is read, with its home, team and
   * about pages in facts.pages; may add people (marked with their source and confidence), set levels the rules
   * couldn't, and add facts.model. Returns its steps for the log. Off when not given.
   */
  refineFacts?: (facts: WebsiteFacts, company: { name: string | null; website: string; domain?: string | null; country?: string | null }) => Promise<StepLog[]>;
  /** Check every phone found (libphonenumber, local): valid ones formatted, invalid ones dropped. Default on. */
  checkPhones?: boolean;
  /** The free public sources (company-sources.ts runCompanySources), run alongside the people search; off when not given. */
  sources?: (site: SiteInfo) => Promise<SourcesOutcome>;
  /** Common Crawl's copy of the site (commoncrawl.ts readArchivedSite), for when the live site can't be read; off when not given. */
  archive?: (website: string, reason: "down" | "blocked") => Promise<ArchivedSite | null>;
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
        keepPages: Boolean(deps.refineFacts),
        render: deps.render ?? null,
        ...(deps.detectStack ? { detectStack: deps.detectStack } : {}),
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
  // The live site is down or turns bots away: Common Crawl's copy of it, when there is one.
  if (facts.unreachable && deps.archive) {
    progress({ stage: "Reading an archived copy of their website", detail: "Common Crawl", percent: 20 });
    const ta = now();
    try {
      const archived = await deps.archive(company.website, facts.unreachable);
      if (archived) {
        facts = archived.facts;
        log.push({ source: "commoncrawl", ok: true, fields: [...(facts.emails.length ? ["email"] : []), ...(facts.phones.length ? ["phone"] : []), ...(facts.people.length ? ["people"] : []), ...(facts.tech.length ? ["tech"] : [])], confidence: 0.7, costCredits: 0, ms: now() - ta, note: describeArchive(archived.archive) });
      } else log.push({ source: "commoncrawl", ok: true, fields: [], confidence: null, costCredits: 0, ms: now() - ta, note: "Common Crawl has no copy of the site in its last three crawls." });
    } catch (e) {
      log.push({ source: "commoncrawl", ok: false, fields: [], confidence: null, costCredits: 0, ms: now() - ta, error: e instanceof Error ? e.message.slice(0, 300) : "Common Crawl didn't answer." });
    }
  }

  if (deps.refineFacts) {
    const t1 = now();
    progress({ stage: "Reading their website", detail: "Local models", percent: 36 });
    try {
      log.push(...(await deps.refineFacts(facts, company)));
    } catch (e) {
      log.push({ source: "local_models", ok: false, fields: [], confidence: null, costCredits: 0, ms: now() - t1, error: e instanceof Error ? e.message.slice(0, 300) : "The local models failed" });
    }
  }
  delete facts.pages;

  const domain = hostOf(company.domain || new URL(facts.url).hostname);
  // Phones, checked locally with the company's country as the default region.
  const region = phoneRegion(company.country, domain);
  if (deps.checkPhones !== false && facts.phones.length) {
    const checked = checkPhones(facts.phones.map((p) => p.number), region);
    const where = new Map(facts.phones.map((p) => [p.number, p.foundOn]));
    facts.phones = checked.valid.map((p) => ({ number: p.e164, foundOn: where.get(p.raw) ?? facts!.url, display: p.display, type: p.type, country: p.country }));
    log.push({
      source: "phones",
      ok: checked.valid.length > 0,
      fields: checked.valid.length ? ["phone"] : [],
      confidence: checked.valid.length ? 0.95 : null,
      costCredits: 0,
      ms: 0,
      note: `${describePhoneCheck(checked)}${checked.invalid.length ? ` Dropped: ${checked.invalid.slice(0, 3).map((x) => `${x.raw} (${x.reason})`).join(", ")}.` : ""}${region ? "" : " No country known, so only numbers with a country code count."}`.slice(0, 900),
    });
  }
  // The free public sources run alongside everything below; they're read at the end.
  const sourcesRun = deps.sources ? deps.sources(siteInfoFromFacts(facts, domain, { name: company.name, country: company.country ?? null })).catch(() => undefined) : Promise.resolve(undefined);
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
    // schema.org JobPosting data on their own careers page: a board without an applicant tracking system.
    const posted = facts!.jobPostings;
    const fromPage = posted ? summariseJobs(posted.jobs, websiteBoard(posted.url), new Date(now()).toISOString()) : null;
    if (!boards.length) {
      log.push({
        source: "hiring",
        ok: !!fromPage,
        fields: fromPage ? ["hiring"] : [],
        confidence: fromPage ? 0.9 : null,
        costCredits: 0,
        ms: 0,
        note: fromPage ? `${describeHiring(fromPage)} (job postings on their careers page)` : "No public job board linked from their website.",
      });
      return fromPage;
    }
    try {
      const h = (await deps.findHiring!(boards)) ?? fromPage;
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
  type Candidate = { name: string; role: string | null; foundOn: string; email: string | null; linkedin: string | null; source?: "website" | "companies_house" | "gliner" | "qwen"; appointedOn?: string | null; confidence?: number; seniority?: string | null; department?: string | null; titleConfidence?: number };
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
        hunter: deps.hunter,
        hunterVerify: deps.hunterVerify,
        providers: deps.emailProviders,
        // With the batch lookup, paid lookups wait until every person's free steps are done.
        betterContact: deps.betterContactBatch ? undefined : deps.betterContact,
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
      seniority: (p.seniority as Seniority | null | undefined) ?? seniorityOf(p.role),
      linkedin: p.linkedin,
      ...(p.linkedin ? { linkedinSource: "website" as const } : {}),
      foundOn: p.foundOn,
      ...(p.source === "companies_house" ? { source: "companies_house" as const, appointedOn: p.appointedOn ?? null } : {}),
      ...(p.source === "gliner" || p.source === "qwen" ? { source: p.source, sourceConfidence: p.confidence ?? 0.5 } : {}),
      ...(p.department ? { department: p.department, titleConfidence: p.titleConfidence ?? 0.5 } : {}),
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
  if (deps.betterContactBatch && deps.allowPaid && budget > 0) {
    const paid = await paidLookups(people, { companyName: company.name, domain }, budget, deps, progress, now);
    spent += paid;
    budget -= paid;
  }
  // People's phones (paid lookups): kept in E.164 when valid, kept but flagged when not.
  if (deps.checkPhones !== false) {
    for (const p of people) {
      if (!p.phone) continue;
      const v = checkPhone(p.phone, region);
      if (v.valid) {
        p.phone = v.e164;
        p.phoneCheck = { valid: true, display: v.display, type: v.type };
      } else p.phoneCheck = { valid: false, reason: v.reason };
    }
  }
  let sources: SourcesOutcome | undefined;
  if (deps.sources) {
    progress({ stage: "Checking public records", detail: "DNS, feeds, web archive, certificate logs, government awards, GitHub and Hacker News", percent: 96 });
    sources = await sourcesRun;
    if (sources) {
      log.push(...sources.log);
      if (sources.dnsTools) facts.tech = mergeDnsTech(facts.tech, sources.dnsTools);
      if (sources.githubTech) facts.tech = mergeGithubTech(facts.tech, sources.githubTech);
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
    ...(sources ? { sources } : {}),
  };
}

/**
 * Paid lookups for everyone who still needs them, in one go: people without a
 * verified email (and, with enrichPhone, without a phone), as many as the
 * budget covers at the worst case, submitted together and polled together.
 * Credits are charged only for what came back: an email found, a phone found.
 * A lookup that times out costs nothing now (its answer is read next time),
 * and an answer an earlier run paid for costs nothing again.
 */
async function paidLookups(
  people: FoundPerson[],
  company: { companyName: string | null; domain: string },
  budget: number,
  deps: EnrichCompanyDeps,
  progress: (u: { stage: string; detail?: string; percent?: number }) => void,
  now: () => number,
): Promise<number> {
  const emailCost = deps.paidCostCredits ?? 1;
  const phoneCost = deps.enrichPhone ? (deps.phoneCostCredits ?? 10) : 0;
  const requests: BetterContactRequest[] = [];
  const byKey = new Map<string, FoundPerson>();
  let held = 0;
  for (const [i, p] of people.entries()) {
    if (!p.lastName || (!company.domain && !company.companyName)) continue;
    const email = p.email?.status !== "valid";
    const phone = !!deps.enrichPhone && !p.phone;
    if (!email && !phone) continue;
    const worst = (email ? emailCost : 0) + (phone ? phoneCost : 0);
    if (held + worst > budget) {
      p.log.push({ source: "bettercontact", ok: false, fields: [], confidence: null, costCredits: 0, ms: 0, note: "Skipped: no paid credits left for lookups." });
      continue;
    }
    held += worst;
    const key = String(i);
    byKey.set(key, p);
    requests.push({ key, email, phone, input: { firstName: p.firstName, lastName: p.lastName, companyName: company.companyName, companyDomain: company.domain, linkedinUrl: p.linkedin } });
  }
  if (!requests.length) return 0;
  progress({ stage: "Paid lookups", detail: `${requests.length} ${requests.length === 1 ? "person" : "people"} at once with BetterContact`, percent: 95 });
  const t0 = now();
  let outcome: BetterContactBatchOutcome;
  try {
    outcome = await deps.betterContactBatch!(requests);
  } catch (e) {
    // Refused (no credits, a bad key): nothing came back, so nothing is charged.
    for (const r of requests) {
      byKey.get(r.key)!.log.push({ source: "bettercontact", ok: false, fields: [], confidence: null, costCredits: 0, ms: now() - t0, error: e instanceof Error ? e.message.slice(0, 300) : "BetterContact failed" });
    }
    return 0;
  }
  let spent = 0;
  const timedOut = new Set(outcome.timedOut);
  for (const r of requests) {
    const p = byKey.get(r.key)!;
    const ms = now() - t0;
    if (timedOut.has(r.key)) {
      p.log.push({ source: "bettercontact", ok: false, fields: [], confidence: null, costCredits: 0, ms, note: "BetterContact didn't finish in time. Nothing was charged; the next enrichment reads its answer." });
      continue;
    }
    const res = outcome.results.get(r.key);
    if (!res) continue;
    const gotEmail = r.email && !!res.email && !!res.emailStatus && res.emailStatus !== "invalid";
    const gotPhone = r.phone && !!res.phone;
    if (gotEmail) p.email = betterFinding(p.email, { address: res.email!, status: res.emailStatus as "valid" | "risky", source: "bettercontact", confidence: res.emailStatus === "valid" ? 0.9 : 0.6 });
    if (gotPhone) p.phone = res.phone;
    // Charged only for data that came back, and never twice for an answer an earlier run paid for.
    const charged = res.cached ? 0 : (gotEmail ? emailCost : 0) + (gotPhone ? phoneCost : 0);
    p.costCredits += charged;
    spent += charged;
    p.log.push({
      source: "bettercontact",
      ok: gotEmail || gotPhone,
      fields: [...(gotEmail ? ["email", "email_status"] : []), ...(gotPhone ? ["phone"] : [])],
      confidence: gotEmail ? (res.emailStatus === "valid" ? 0.9 : 0.6) : null,
      costCredits: charged,
      ms,
      note: res.cached ? "From an earlier BetterContact answer (already paid for)." : gotEmail || gotPhone ? `Found via ${res.provider ?? "BetterContact"}.` : "Nothing found.",
    });
  }
  return spent;
}

/**
 * Enrichment for a company with no website anywhere: open registries (by
 * name and place) and the directors they list, plus a check of the company's
 * own address. Marked websiteNotFound, so the run succeeds with what it could.
 */
export async function enrichCompanyWithoutWebsite(
  company: { name: string | null; email?: string | null; country?: string | null; postcode?: string | null; city?: string | null },
  deps: Pick<EnrichCompanyDeps, "findFacts" | "resolveMx" | "now">,
): Promise<CompanyEnrichment> {
  const now = deps.now ?? Date.now;
  const log: StepLog[] = [{ source: "website", ok: false, fields: [], confidence: null, costCredits: 0, ms: 0, note: "Website not found: enriched from registries and what's already known." }];
  const registry = deps.findFacts
    ? await deps.findFacts({ name: company.name, domain: null, website: null, country: company.country ?? null, postcode: company.postcode ?? null, city: company.city ?? null }).catch(() => undefined)
    : undefined;
  if (registry) log.push(...registry.log);
  const people: FoundPerson[] = [];
  for (const d of registry?.directors ?? []) {
    const name = splitName(d.name);
    if (!name) continue;
    people.push({
      name: name.display,
      firstName: name.first,
      lastName: name.last,
      role: d.role,
      seniority: seniorityOf(d.role),
      linkedin: null,
      foundOn: d.url,
      source: "companies_house",
      appointedOn: d.appointedOn,
      email: null,
      phone: null,
      log: [],
      costCredits: 0,
    });
  }
  const t0 = now();
  const companyEmail = company.email ? { address: company.email.toLowerCase(), check: await checkEmail(company.email, { resolveMx: deps.resolveMx }) } : null;
  if (companyEmail) log.push({ source: "checks", ok: companyEmail.check.status !== "invalid", fields: ["email_status"], confidence: null, costCredits: 0, ms: now() - t0, note: companyEmail.check.reason });
  return { facts: null, pattern: null, companyEmail, people, log, costCredits: 0, ...(registry ? { registry } : {}), websiteNotFound: true };
}
