// Turns an enrichment outcome into the rows to write: the company update
// (with where each field came from), new and updated contacts, the
// per-source log and the score. Pure, so the worker (SQL) and the web app
// (Supabase client) write exactly the same thing.
//
// Consent: people found on a website are business contacts with consent
// 'none'. Nothing here ever raises consent.

import { mergeFacts, type CompanyFacts } from "./facts";
import { siteTopicText } from "./topics/site-text";
import { hiringSignal, type HiringSummary, type SignalDraft } from "./hiring";
import type { CompanyEnrichment } from "./people";
import { scoreLead, type LeadScore, type LookalikeInput, type ScoreProfile } from "./score";
import { toDbStatus } from "./verify";
import type { EmailFinding, StepLog } from "./waterfall";

export type ExistingCompany = {
  name: string;
  website: string | null;
  domain: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  city: string | null;
  country: string | null;
  category: string | null;
  enrichment: Record<string, unknown> | null;
  postcode?: string | null;
  /** The last job-board summary (companies.hiring). */
  hiring?: HiringSummary | null;
  /** Facts from open registries so far (companies.facts). */
  facts?: CompanyFacts | null;
  /** company_topics' look-alike score, for the optional "similar to your customers" factor (undefined: not loaded). */
  lookalike?: LookalikeInput;
  /** feat/ai-profiles: the company profile (companies.profile), for the fit score's category factor. */
  profile?: { fields?: Record<string, { items?: { value: string }[] } | undefined> } | null;
};

export type ExistingContact = {
  id: string;
  full_name: string | null;
  email: string | null;
  email_status: string | null;
  /** Optional so older callers still work; when given, a searched LinkedIn link never replaces it. */
  linkedin_url?: string | null;
  enrichment?: Record<string, unknown> | null;
};

export type Provenance = {
  source: string;
  at: string;
  cost_credits: number;
  confidence?: number;
  url?: string;
  pattern?: string;
  /** Phones (phones.ts): the display form, the line type, and false when the number failed the check. */
  display?: string;
  phone_type?: string | null;
  valid?: boolean;
  /** Read from Common Crawl's copy of the site: when it was captured and in which crawl. */
  captured_at?: string;
  crawl?: string;
  crawl_name?: string;
  reason?: string;
  pages?: number;
  /** A value the local models set (stage 2b), such as a contact's department. */
  value?: string;
};

export type ContactWrite = {
  key: string;
  full_name: string;
  first_name: string;
  last_name: string | null;
  role: string | null;
  seniority: string | null;
  linkedin_url: string | null;
  email: string | null;
  email_status: "valid" | "risky" | "invalid" | "unverified" | null;
  email_check: Record<string, unknown> | null;
  email_checked_at: string | null;
  phone: string | null;
  enrichment: Record<string, Provenance>;
  source: { kind: "website" | "companies_house"; url: string };
};

export type LogWrite = {
  /** Contact key (see ContactWrite.key) for people's steps; null for company steps. */
  contactKey: string | null;
  source: string;
  ok: boolean;
  fields: string[];
  confidence: number | null;
  cost_credits: number;
  paid: boolean;
  ms: number;
  note: string | null;
  error: string | null;
};

export type EnrichmentWrite = {
  companyPatch: Record<string, unknown>;
  inserts: (ContactWrite & { kind: "business"; consent: "none" })[];
  updates: { id: string; key: string; patch: Partial<ContactWrite> }[];
  log: LogWrite[];
  score: LeadScore;
  costCredits: number;
  /** Buying signals this enrichment noticed (hiring, registry changes, the free public sources). */
  signals: SignalDraft[];
  /** What each public source saw, for company_intent_checks (so the weekly watch compares against it). */
  checks: { detector: string; state: Record<string, unknown> }[];
  summary: {
    people_found: number;
    people_added: number;
    emails_found: number;
    phones_found: number;
    verified: number;
    pattern: string | null;
    score: number;
    open_roles?: number | null;
    signals?: number;
    /** False when no website could be found (only registries and known people were used). */
    website_found?: boolean;
  };
};

/** A director appointed this recently is news (a new decision maker). */
const NEW_DIRECTOR_DAYS = 90;

const PAID_SOURCES = new Set(["bettercontact"]);
const STATUS_RANK: Record<string, number> = { valid: 3, risky: 2, unverified: 1, invalid: 0 };
const keyOf = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");

function logRows(contactKey: string | null, steps: StepLog[]): LogWrite[] {
  return steps.map((s) => ({
    contactKey,
    source: s.source,
    ok: s.ok,
    fields: s.fields,
    confidence: s.confidence === null ? null : Math.max(0, Math.min(1, Math.round(s.confidence * 100) / 100)),
    cost_credits: Math.max(0, Math.round(s.costCredits)),
    paid: PAID_SOURCES.has(s.source),
    ms: Math.max(0, Math.round(s.ms)),
    note: s.note?.slice(0, 1000) ?? null,
    error: s.error?.slice(0, 1000) ?? null,
  }));
}

function emailProvenance(e: EmailFinding, at: string, cost: number, url?: string): Provenance {
  return { source: e.source, at, cost_credits: cost, confidence: e.confidence, ...(e.pattern ? { pattern: e.pattern } : {}), ...(url ? { url } : {}) };
}

export function planEnrichmentWrite(input: {
  company: ExistingCompany;
  outcome: CompanyEnrichment;
  existingContacts: ExistingContact[];
  profile: ScoreProfile;
  at: string;
}): EnrichmentWrite {
  const { company, outcome, at } = input;
  const facts = outcome.facts;
  const enrichment: Record<string, unknown> = { ...(company.enrichment ?? {}) };
  const patch: Record<string, unknown> = {};
  const site = facts?.url;
  // Facts read from Common Crawl's copy of the site say so, with the capture date.
  const archived = facts?.archived;
  const free = (extra: Partial<Provenance> = {}): Provenance => ({
    source: archived ? "commoncrawl" : "website",
    at,
    cost_credits: 0,
    ...(site ? { url: site } : {}),
    ...(archived ? { captured_at: archived.capturedAt, crawl: archived.crawl } : {}),
    ...extra,
  });
  if (archived) enrichment.website = { source: "commoncrawl", at, cost_credits: 0, url: site, captured_at: archived.capturedAt, crawl: archived.crawl, crawl_name: archived.crawlName, reason: archived.reason, pages: archived.pages.length } satisfies Provenance;

  if (facts) {
    patch.enriched_at = at;
    patch.tech = facts.tech;
    // The live site was read for technology (not an archived copy): what it doesn't show is missing, not unknown.
    if (!archived && !facts.unreachable && (facts.pagesRead ?? 0) > 0) {
      patch.tech_read_at = at;
      patch.tech_pages = Math.min(100, facts.pagesRead!);
    }
    patch.socials = facts.socials;
    enrichment.tech = free();
    if (facts.tech.some((t) => t.source === "dns")) enrichment.tech_dns = { source: "dns", at, cost_credits: 0 } satisfies Provenance;
    const gh = facts.tech.some((t) => t.source === "github") ? outcome.sources?.log.find((l) => l.source === "github") : undefined;
    if (gh) enrichment.tech_github = { source: "github", at, cost_credits: 0 } satisfies Provenance;
    enrichment.socials = free();
    // The local models (stage 2b): top industries by meaning (the category too when there is none yet) and a summary.
    const top = facts.model?.industries?.[0];
    if (facts.model?.industries?.length) enrichment.industries = { source: "e5", at, cost_credits: 0, value: facts.model.industries };
    if (top && !company.category) {
      patch.category = top.name;
      enrichment.category = { source: "e5", at, cost_credits: 0, confidence: top.score };
    }
    // The site's own words (title, description, about text) for topic groups and look-alikes, read later without the site.
    const siteText = siteTopicText(facts);
    if (siteText) enrichment.site_text = { ...free(), value: siteText };
    if (facts.model?.summary) enrichment.summary = { source: facts.model.summarySource ?? "qwen", at, cost_credits: 0, value: facts.model.summary };
    if (!company.email && outcome.companyEmail && outcome.companyEmail.check.status !== "invalid") {
      patch.email = outcome.companyEmail.address;
      enrichment.email = free({ confidence: 0.9 });
    }
    if (!company.phone && facts.phones[0]) {
      // A landline is the company's number; a mobile is often one person's. Prefer the landline.
      const main = facts.phones.find((p) => p.type === "fixed_line" || p.type === "toll_free") ?? facts.phones[0];
      patch.phone = main.number;
      enrichment.phone = free({ confidence: main.display ? 0.95 : 0.9, ...(main.display ? { display: main.display, phone_type: main.type ?? null } : {}) });
    }
    if (!company.address && facts.address) {
      patch.address = facts.address;
      enrichment.address = free({ confidence: 0.8 });
    }
  }
  if (outcome.websiteNotFound) {
    // Enriched as far as it goes without a website: the page says "website not found".
    patch.enriched_at = at;
    enrichment.website = { source: "not_found", at, cost_credits: 0 } satisfies Provenance;
    if (!company.email && outcome.companyEmail && outcome.companyEmail.check.status !== "invalid") {
      patch.email = outcome.companyEmail.address;
    }
  }
  if (outcome.pattern) {
    patch.email_pattern = { pattern: outcome.pattern.pattern, confidence: outcome.pattern.confidence, examples: outcome.pattern.examples.slice(0, 5) };
    enrichment.email_pattern = free({ confidence: outcome.pattern.confidence });
  }
  // Hiring: undefined means the board wasn't checked (or failed), so the last summary stays.
  if (outcome.hiring !== undefined) {
    patch.hiring = outcome.hiring;
    enrichment.hiring = { source: "hiring", at, cost_credits: 0, ...(outcome.hiring ? { url: outcome.hiring.board_url } : {}) } satisfies Provenance;
  }
  let registryFacts: CompanyFacts | null = company.facts ?? null;
  if (outcome.registry && Object.keys(outcome.registry.facts).length) {
    registryFacts = mergeFacts(company.facts, outcome.registry.facts);
    patch.facts = registryFacts;
    enrichment.facts = { source: "registries", at, cost_credits: 0 } satisfies Provenance;
  }
  patch.enrichment = enrichment;

  const signals: SignalDraft[] = [];
  const hired = hiringSignal(company.hiring, outcome.hiring);
  if (hired) signals.push(hired);
  const before = company.facts?.status;
  const after = outcome.registry?.facts.status;
  if (before && after && before.source === after.source && before.value !== after.value) {
    signals.push({ kind: "registry", title: `Company status changed: ${before.value} to ${after.value}`, detail: { source: after.source, url: after.url ?? null, before: before.value, after: after.value } });
  }

  const checks = Object.entries(outcome.sources?.states ?? {}).map(([detector, state]) => ({ detector, state: state! }));

  const byName = new Map(input.existingContacts.filter((c) => c.full_name).map((c) => [keyOf(c.full_name!), c]));
  const byEmail = new Map(input.existingContacts.filter((c) => c.email).map((c) => [c.email!.toLowerCase(), c]));
  const inserts: EnrichmentWrite["inserts"] = [];
  const updates: EnrichmentWrite["updates"] = [];
  const log: LogWrite[] = logRows(null, outcome.log);
  const taken = new Set<string>(byEmail.keys());

  for (const p of outcome.people) {
    const key = keyOf(p.name);
    const e = p.email && p.email.status !== "invalid" ? p.email : null;
    const write: ContactWrite = {
      key,
      full_name: p.name,
      first_name: p.firstName,
      last_name: p.lastName,
      role: p.role,
      seniority: p.seniority,
      linkedin_url: p.linkedin,
      email: e?.address ?? null,
      email_status: e ? e.status : null,
      email_check: e ? { source: e.source, confidence: e.confidence, pattern: e.pattern ?? null, checks: e.checks ?? null, catch_all: e.catchAll ?? null, at } : null,
      email_checked_at: e ? at : null,
      phone: p.phone,
      enrichment: {
        ...(e ? { email: emailProvenance(e, at, p.costCredits, e.source === "website" ? p.foundOn : undefined) } : {}),
        role: { source: p.source ?? "website", at, cost_credits: 0, url: p.foundOn, ...(p.sourceConfidence !== undefined ? { confidence: p.sourceConfidence } : {}) },
        ...(p.department ? { department: { source: "e5", at, cost_credits: 0, value: p.department, confidence: p.titleConfidence ?? 0.5 } } : {}),
        ...(p.linkedin
          ? {
              linkedin_url:
                p.linkedinSource === "search"
                  ? { source: "web_search", at, cost_credits: 0, confidence: p.linkedinConfidence ?? 0.5 }
                  : { source: "website", at, cost_credits: 0, url: p.foundOn },
            }
          : {}),
        ...(p.phone
          ? {
              phone: {
                source: "bettercontact",
                at,
                cost_credits: p.costCredits,
                ...(p.phoneCheck?.valid ? { display: p.phoneCheck.display, phone_type: p.phoneCheck.type } : p.phoneCheck ? { valid: false } : {}),
              },
            }
          : {}),
      },
      source: { kind: p.source === "companies_house" ? "companies_house" : "website", url: p.foundOn },
    };
    const recent = p.source === "companies_house" && p.appointedOn && Date.parse(at) - Date.parse(p.appointedOn) <= NEW_DIRECTOR_DAYS * 86_400_000;
    if (recent && !byName.has(key)) {
      signals.push({ kind: "registry", title: `New director: ${p.name} (appointed ${p.appointedOn})`, detail: { source: "companies_house", url: p.foundOn, name: p.name, appointed_on: p.appointedOn } });
    }
    log.push(...logRows(key, p.log));
    // Match by name; by email only for a contact with no name (a guessed address
    // that belongs to someone else must not merge two people).
    const sameEmail = write.email ? byEmail.get(write.email) : undefined;
    const existing = byName.get(key) ?? (sameEmail && !sameEmail.full_name ? sameEmail : undefined);
    if (existing) {
      const better = write.email && (!existing.email || (STATUS_RANK[write.email_status ?? "unverified"] ?? 0) > (STATUS_RANK[existing.email_status ?? "unverified"] ?? 0));
      const emailFree = write.email && (!taken.has(write.email) || existing.email?.toLowerCase() === write.email);
      // A LinkedIn link from a web search is a guess: it fills an empty field, never replaces one.
      const searched = p.linkedinSource === "search";
      const linkedin = searched && existing.linkedin_url ? null : write.linkedin_url;
      const up: Partial<ContactWrite> = { role: write.role, seniority: write.seniority, linkedin_url: linkedin, first_name: write.first_name, last_name: write.last_name };
      if (better && emailFree) Object.assign(up, { email: write.email, email_status: write.email_status, email_check: write.email_check, email_checked_at: at, enrichment: write.enrichment });
      else if (linkedin && write.enrichment.linkedin_url) {
        // Record where the link came from (the page marks searched links as "likely").
        Object.assign(up, { enrichment: { ...(existing.enrichment ?? {}), linkedin_url: write.enrichment.linkedin_url } });
      }
      updates.push({ id: existing.id, key, patch: Object.fromEntries(Object.entries(up).filter(([, v]) => v !== null && v !== undefined)) });
      continue;
    }
    if (write.email && taken.has(write.email)) {
      // Someone else already has this address (contacts are unique by email); keep the person without it.
      Object.assign(write, { email: null, email_status: null, email_check: null, email_checked_at: null });
    }
    if (write.email) taken.add(write.email);
    inserts.push({ ...write, kind: "business", consent: "none" });
  }

  // The free public sources' signals come after hiring, registry and director news; each event has a dedupe key.
  if (outcome.sources) signals.push(...[...outcome.sources.signals].sort((a, b) => (b.strength ?? 0) - (a.strength ?? 0)));

  const statuses = [
    ...outcome.people.map((p) => p.email?.status),
    outcome.companyEmail ? toDbStatus(outcome.companyEmail.check.status) : undefined,
    ...input.existingContacts.map((c) => c.email_status ?? undefined),
  ].filter((s): s is "valid" | "risky" | "unverified" | "invalid" => !!s);
  const best = statuses.sort((a, b) => STATUS_RANK[b]! - STATUS_RANK[a]!)[0] ?? null;
  const peopleCount = new Set([...outcome.people.map((p) => keyOf(p.name)), ...input.existingContacts.map((c) => keyOf(c.full_name ?? c.id))]).size;
  const score = scoreLead(
    {
      category: (patch.category as string | undefined) ?? company.category,
      city: company.city,
      country: company.country,
      address: (patch.address as string | undefined) ?? company.address,
      website: company.website,
      email: (patch.email as string | undefined) ?? company.email,
      phone: (patch.phone as string | undefined) ?? company.phone,
      tech: facts?.tech ?? [],
      peopleCount,
      bestEmailStatus: best,
      employees: registryFacts?.employees?.count ?? null,
      employeesSource: registryFacts?.employees?.source ?? null,
      hiring: outcome.hiring !== undefined ? outcome.hiring : (company.hiring ?? null),
      ...(company.lookalike !== undefined ? { lookalike: company.lookalike } : {}),
      name: company.name,
      domain: company.domain,
      techRead: !!facts,
      ...(company.profile?.fields
        ? { profile: { businessModel: company.profile.fields.business_model?.items?.[0]?.value ?? null, industriesServed: (company.profile.fields.industries_served?.items ?? []).map((i) => i.value) } }
        : {}),
    },
    input.profile,
  );
  patch.fit_score = score.score;
  patch.score_reasons = score.reasons;
  patch.profile_excluded = score.excluded?.text ?? null;
  patch.scored_at = at;
  patch.updated_at = at;

  return {
    companyPatch: patch,
    inserts,
    updates,
    log,
    score,
    costCredits: outcome.costCredits,
    // Hiring and registry first, then the sources' strongest: 8 at most per run.
    signals: signals.slice(0, 8),
    checks,
    summary: {
      people_found: outcome.people.length,
      people_added: inserts.length,
      // People's addresses plus the company's own address, when one was found.
      emails_found:
        outcome.people.filter((p) => p.email && p.email.status !== "invalid").length +
        (outcome.companyEmail &&
        outcome.companyEmail.check.status !== "invalid" &&
        !outcome.people.some((p) => p.email?.address.toLowerCase() === outcome.companyEmail!.address.toLowerCase())
          ? 1
          : 0),
      phones_found: (facts?.phones.length ?? 0) + outcome.people.filter((p) => p.phone).length,
      verified: outcome.people.filter((p) => p.email?.status === "valid").length,
      pattern: outcome.pattern?.pattern ?? null,
      score: score.score,
      ...(outcome.hiring !== undefined ? { open_roles: outcome.hiring?.open_roles ?? 0 } : {}),
      ...(signals.length ? { signals: Math.min(8, signals.length) } : {}),
      ...(outcome.websiteNotFound ? { website_found: false } : {}),
    },
  };
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "Found 1 person, 2 emails (1 verified) and 1 phone." for messages and the activity feed. */
export function enrichmentSentence(s: EnrichmentWrite["summary"]): string {
  const parts = [count(s.people_found, "person", "people"), `${count(s.emails_found, "email", "emails")}${s.verified ? ` (${s.verified} verified)` : ""}`];
  if (s.phones_found) parts.push(count(s.phones_found, "phone", "phones"));
  const list = parts.length > 2 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts.join(" and ");
  return `${s.website_found === false ? "Website not found. " : ""}Found ${list}.`;
}
