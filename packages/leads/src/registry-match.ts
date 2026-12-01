// Shared by the national company registers added in 1.1.02 (Norway's
// Brønnøysund, France's Recherche d'entreprises, Finland's PRH and
// Australia's ABN Lookup): picking the register record that is a company,
// and turning a change at the register into a registry signal.
//
// Matching is conservative (docs/intelligence-plan.md, "Data sources"): a
// similar name is never enough. A record is used only when
//   - its legal name, without legal forms, is the company's name, and the
//     company's website, postcode or town agrees with the register; or
//   - the register lists the company's own website (and the names are close).
// When two records qualify equally, none is used.
//
// Officers: only roles are kept. A person's name is hashed with the
// register's number for the company (never stored), so a change of who
// holds a role can be noticed without keeping who they are.

import { createHash } from "@climbos/platform/crypto";
import { nameSimilarity } from "./company-names";
import { countryCode, legalNameKey } from "./gleif";
import type { SignalDraft } from "./hiring";
import { bareDomain } from "./source-cache";

export type RegisterCandidate = {
  id: string;
  name: string;
  /** Other names the register lists (earlier or secondary names). */
  otherNames?: string[];
  website?: string | null;
  postcode?: string | null;
  city?: string | null;
  active?: boolean;
};

export type MatchCompany = { name: string | null; domain?: string | null; website?: string | null; postcode?: string | null; city?: string | null };

export type RegisterMatch<C extends RegisterCandidate> = { candidate: C; confidence: number; basis: "website" | "name_postcode" | "name_city" };

const plainText = (s: string | null | undefined) =>
  (s ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const postcodeKey = (s: string | null | undefined) => (s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const cityKey = (s: string | null | undefined) => plainText(s).replace(/\bsaint\b/g, "st");

/** "www.Equinor.com/" -> "equinor.com". Null when it isn't a web address. */
export function websiteDomain(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  return bareDomain(s.replace(/^https?:\/\//i, "").split(/[/?#]/)[0]!);
}

/**
 * The record that is this company, or null. See the file header for the rule;
 * `confidence` is 0.95 on the website, 0.9 on the name and postcode, 0.8 on
 * the name and town.
 */
export function pickRegisterMatch<C extends RegisterCandidate>(company: MatchCompany, candidates: readonly C[]): RegisterMatch<C> | null {
  if (!company.name?.trim()) return null;
  const want = legalNameKey(company.name);
  const domain = websiteDomain(company.domain ?? company.website ?? null);
  const pc = postcodeKey(company.postcode);
  const city = cityKey(company.city);
  const scored: RegisterMatch<C>[] = [];
  for (const c of candidates) {
    const names = [c.name, ...(c.otherNames ?? [])].filter((n) => n?.trim());
    const sameName = !!want && names.some((n) => legalNameKey(n) === want);
    const closeName = names.some((n) => nameSimilarity(company.name!, n) >= 0.5);
    const site = websiteDomain(c.website);
    if (domain && site && site === domain && (sameName || closeName)) {
      scored.push({ candidate: c, confidence: 0.95, basis: "website" });
      continue;
    }
    if (!sameName) continue;
    // A register that lists another website for this name is another company.
    if (domain && site && site !== domain) continue;
    if (pc && postcodeKey(c.postcode) === pc) scored.push({ candidate: c, confidence: 0.9, basis: "name_postcode" });
    else if (city && cityKey(c.city) === city) scored.push({ candidate: c, confidence: 0.8, basis: "name_city" });
  }
  if (!scored.length) return null;
  scored.sort((a, b) => b.confidence - a.confidence || Number(b.candidate.active !== false) - Number(a.candidate.active !== false));
  const [best, next] = scored;
  // Two records as likely as each other (same basis, both active or both not): don't guess.
  if (next && next.confidence === best!.confidence && (next.candidate.active !== false) === (best!.candidate.active !== false)) return null;
  return best!;
}

/** The register a company belongs in, by its country (or country-code domain, or a country another register gave). */
export function registerCountry(c: { country?: string | null; domain?: string | null }, hint?: string | null): string | null {
  if (c.country?.trim()) return countryCode(c.country);
  const tld = (c.domain ?? "").trim().toLowerCase().replace(/\.$/, "").split(".").pop() ?? "";
  if (["no", "fr", "fi", "au"].includes(tld)) return tld.toUpperCase();
  return countryCode(hint);
}

/** A person's name as a short one-way hash with the company's register number (never stored as a name). */
export function officerHash(registerId: string, name: string): string {
  const n = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z]+/g, " ")
    .trim();
  return createHash("sha256").update(`${registerId}\u0000${n}`).digest("hex").slice(0, 16);
}

/** What a register says about a company today, for spotting changes between checks. */
export type RegisterReading = {
  /** The register's own status words ("Active", "Bankrupt", "Removed from register"). */
  status: string | null;
  /** True when the status means the company is closing or closed (bankruptcy, liquidation, struck off). */
  closing: boolean;
  /** Registered address, without street lines: "4035 Stavanger, NO". */
  address: string | null;
  /** Roles held, each with its holder hashed ("DAGL:3fa2…"); null when the register gives no officers. */
  officers: string[] | null;
  /** The record's page at the register. */
  url: string;
};

/** Plain names for the roles the registers use (Norwegian codes, French titles kept as they are). */
export type RoleLabel = (role: string) => string;

/**
 * Registry signals between two readings: a status change (closing ones
 * stronger), a move of the registered address, and officers joining or
 * leaving a role (role names only). Nothing on the first reading.
 */
export function registerChanges(
  prev: RegisterReading | null,
  next: RegisterReading,
  opts: { source: string; register: string; registerId: string; at: string; roleLabel?: RoleLabel },
): SignalDraft[] {
  if (!prev) return [];
  const out: SignalDraft[] = [];
  const day = opts.at.slice(0, 10);
  const base = { kind: "registry" as const, source: opts.source, sourceUrl: next.url, eventAt: opts.at };
  if (next.status && prev.status && next.status !== prev.status) {
    out.push({
      ...base,
      title: `${opts.register}: status changed from ${prev.status} to ${next.status}`.slice(0, 300),
      reason: next.closing ? `Register status: ${next.status}`.slice(0, 200) : `Register status changed to ${next.status}`.slice(0, 200),
      detail: { change: "status", from: prev.status, to: next.status, closing: next.closing, register: opts.register, register_id: opts.registerId },
      strength: next.closing ? 0.6 : 0.3,
      dedupeKey: `registry:${opts.source}:status:${next.status.toLowerCase().slice(0, 60)}:${day}`,
    });
  }
  if (next.address && prev.address && next.address !== prev.address) {
    out.push({
      ...base,
      title: `${opts.register}: registered address moved to ${next.address}`.slice(0, 300),
      reason: `Registered office moved to ${next.address}`.slice(0, 200),
      detail: { change: "address", from: prev.address, to: next.address, register: opts.register, register_id: opts.registerId },
      strength: 0.4,
      dedupeKey: `registry:${opts.source}:address:${next.address.toLowerCase().slice(0, 120)}`,
    });
  }
  if (next.officers && prev.officers) {
    const label = opts.roleLabel ?? ((r: string) => r);
    const role = (o: string) => o.slice(0, o.lastIndexOf(":"));
    const before = new Set(prev.officers);
    const now = new Set(next.officers);
    const joined = next.officers.filter((o) => !before.has(o));
    const left = prev.officers.filter((o) => !now.has(o));
    // A register that suddenly lists nobody (or everyone new) is a data change, not news.
    const reshuffle = prev.officers.length >= 3 && joined.length >= prev.officers.length && left.length >= prev.officers.length;
    if (!reshuffle) {
      const summary = (list: string[]) => {
        const counts = new Map<string, number>();
        for (const o of list) counts.set(label(role(o)), (counts.get(label(role(o))) ?? 0) + 1);
        return [...counts].map(([r, n]) => (n > 1 ? `${n} × ${r}` : r)).join(", ");
      };
      if (joined.length) {
        out.push({
          ...base,
          kind: "leadership",
          title: `${opts.register}: new ${summary(joined)}`.slice(0, 300),
          reason: `New officer at the register: ${summary(joined)}`.slice(0, 200),
          detail: { change: "officers_joined", roles: joined.map(role), register: opts.register, register_id: opts.registerId },
          strength: 0.6,
          dedupeKey: `registry:${opts.source}:joined:${[...joined].sort().join("|").slice(0, 240)}`,
        });
      }
      if (left.length) {
        out.push({
          ...base,
          kind: "leadership",
          title: `${opts.register}: ${summary(left)} left`.slice(0, 300),
          reason: `Officer left, per the register: ${summary(left)}`.slice(0, 200),
          detail: { change: "officers_left", roles: left.map(role), register: opts.register, register_id: opts.registerId },
          strength: 0.5,
          dedupeKey: `registry:${opts.source}:left:${[...left].sort().join("|").slice(0, 240)}`,
        });
      }
    }
  }
  return out;
}
