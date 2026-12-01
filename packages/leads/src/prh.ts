// Finnish company facts from the Finnish Patent and Registration Office's
// open data (PRH, YTJ open data API v3): free, no key, no registration.
//
// Checked 2026-12-01 against https://avoindata.prh.fi/en/ytj/swagger-ui and
// its schema (/opendata-ytj-api/v3/schema):
//   - GET /companies?name=... (100 a page) or /companies?businessId=0112038-9.
//   - No published request limit (the API documents 429); climbOS sends one a second.
//   - Licence CC BY 4.0 (info.license in the schema): reuse, including commercial,
//     crediting PRH; PRH's and YTJ's logos may not be used.
//   - No officers in the open data, so register changes are status, situation
//     (restructuring, liquidation, bankruptcy) and address.
// Codes: tradeRegisterStatus REK_KDI (1 registered, 2 removed, 4 ceased),
// companySituations SANE (restructuring), SELTILA (liquidation), KONK (bankruptcy).

import { sourceClient, type SourceAdapterInfo, type SourceClient, type SourceClientDeps } from "./intel-sources/adapter";
import type { CompanyFacts, SourceResult } from "./facts";
import { pickRegisterMatch, type MatchCompany, type RegisterCandidate, type RegisterReading } from "./registry-match";

export const PRH: SourceAdapterInfo = {
  id: "prh",
  name: "Finnish Patent and Registration Office (PRH)",
  homepage: "https://avoindata.prh.fi/en/ytj/swagger-ui",
  auth: { kind: "none" },
  rateLimit: { requests: 1, perMs: 1_000, published: "No published limit (429 when too fast); climbOS sends one request a second." },
  retry: { attempts: 3, baseMs: 2_000, maxWaitMs: 30_000 },
  cost: "Free, no key.",
  terms: "CC BY 4.0: reuse, including commercial, crediting PRH. PRH and YTJ logos aren't used.",
  attribution: "Source: Finnish Patent and Registration Office (PRH), CC BY 4.0",
  checked: "2026-12-01",
};

export const PRH_API = "https://avoindata.prh.fi/opendata-ytj-api/v3";
export const ytjUrl = (businessId: string) => `https://tietopalvelu.ytj.fi/yritys/${encodeURIComponent(businessId)}`;

export const prhClient = (deps: SourceClientDeps = {}): SourceClient => sourceClient(PRH, deps);

type Described = { type?: string; descriptions?: { languageCode?: string; description?: string }[] };
type PrhAddress = { type?: number; street?: string; postCode?: string; postOffices?: { city?: string; languageCode?: string }[] };
export type PrhCompany = {
  businessId?: { value?: string; registrationDate?: string };
  names?: { name?: string; type?: string; registrationDate?: string; endDate?: string | null }[];
  website?: { url?: string } | null;
  addresses?: PrhAddress[];
  mainBusinessLine?: Described | null;
  companyForms?: (Described & { endDate?: string | null })[];
  companySituations?: { type?: string; registrationDate?: string | null; endDate?: string | null }[];
  tradeRegisterStatus?: string;
  status?: string;
  registrationDate?: string;
};

const english = (d: Described | null | undefined) => d?.descriptions?.find((x) => x.languageCode === "3")?.description ?? d?.descriptions?.[0]?.description ?? null;
const titleCase = (s: string) => s.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (_, sep: string, ch: string) => sep + ch.toUpperCase());

/** The current registered name (type 1, not ended), else the first. */
const currentName = (c: PrhCompany) => c.names?.find((n) => n.type === "1" && !n.endDate)?.name ?? c.names?.find((n) => !n.endDate)?.name ?? c.names?.[0]?.name ?? null;

/** Street address first (type 1), with the Finnish town name (language 1). */
function addressOf(c: PrhCompany): { postcode: string | null; city: string | null } {
  const a = c.addresses?.find((x) => x.type === 1) ?? c.addresses?.[0];
  if (!a) return { postcode: null, city: null };
  const city = a.postOffices?.find((p) => p.languageCode === "1")?.city ?? a.postOffices?.[0]?.city ?? null;
  return { postcode: a.postCode ?? null, city: city ? titleCase(city) : null };
}

const SITUATION: Record<string, string> = { SANE: "Restructuring", SELTILA: "Liquidation", KONK: "Bankruptcy" };

export function prhStatus(c: PrhCompany): { status: string; closing: boolean } {
  const situation = (c.companySituations ?? []).find((s) => !s.endDate && s.type && SITUATION[s.type]);
  if (situation) return { status: SITUATION[situation.type!]!, closing: true };
  if (c.status === "5") return { status: "Business ID invalidated", closing: true };
  if (c.tradeRegisterStatus === "2") return { status: "Removed from register", closing: true };
  if (c.tradeRegisterStatus === "4") return { status: "Ceased", closing: true };
  return { status: "Registered", closing: false };
}

export function prhCandidates(body: unknown): (RegisterCandidate & { company: PrhCompany })[] {
  return ((body as { companies?: PrhCompany[] })?.companies ?? [])
    .filter((c) => c.businessId?.value && currentName(c))
    .map((c) => {
      const a = addressOf(c);
      return {
        id: c.businessId!.value!,
        name: currentName(c)!,
        otherNames: (c.names ?? []).map((n) => n.name ?? "").filter(Boolean),
        website: c.website?.url ?? null,
        postcode: a.postcode,
        city: a.city,
        active: !prhStatus(c).closing,
        company: c,
      };
    });
}

export function parsePrh(c: PrhCompany, at: string, confidence: number): CompanyFacts {
  const id = c.businessId?.value ?? "";
  const src = { source: "prh" as const, at, url: ytjUrl(id), confidence };
  const facts: CompanyFacts = { registry_ids: { value: { prh: id }, at } };
  const name = currentName(c);
  if (name) facts.legal_name = { ...src, value: name };
  facts.status = { ...src, value: prhStatus(c).status };
  const founded = c.businessId?.registrationDate ?? c.registrationDate;
  if (founded && /^\d{4}-\d{2}-\d{2}$/.test(founded)) facts.founded = { ...src, value: founded, year: Number(founded.slice(0, 4)) };
  const line = english(c.mainBusinessLine);
  if (line && c.mainBusinessLine?.type) facts.industry = { ...src, value: `${line} (TOL ${c.mainBusinessLine.type})` };
  const form = english((c.companyForms ?? []).find((f) => !f.endDate));
  if (form) facts.legal_form = { ...src, value: form };
  const a = addressOf(c);
  const office = [a.city, a.postcode, "FI"].filter((x): x is string => !!x).join(", ");
  facts.registered_office = { ...src, value: office };
  facts.country = { ...src, value: "FI" };
  return facts;
}

export function prhReading(c: PrhCompany): RegisterReading {
  const s = prhStatus(c);
  const a = addressOf(c);
  return { status: s.status, closing: s.closing, address: [a.postcode, a.city].filter(Boolean).join(" ") || null, officers: null, url: ytjUrl(c.businessId?.value ?? "") };
}

export async function prhLookup(company: MatchCompany, opts: { client?: SourceClient; at: string }): Promise<SourceResult | null> {
  if (!company.name?.trim()) return null;
  const client = opts.client ?? prhClient();
  const { body } = await client.json({ url: `${PRH_API}/companies?${new URLSearchParams({ name: company.name.slice(0, 160) })}` });
  const match = pickRegisterMatch(company, prhCandidates(body));
  if (!match) return null;
  return { facts: parsePrh(match.candidate.company, opts.at, match.confidence), id: match.candidate.id, confidence: match.confidence };
}

export async function prhRead(businessId: string, opts: { client?: SourceClient }): Promise<RegisterReading | null> {
  if (!/^\d{7}-\d$/.test(businessId)) return null;
  const client = opts.client ?? prhClient();
  const { body } = await client.json<{ companies?: PrhCompany[] }>({ url: `${PRH_API}/companies?${new URLSearchParams({ businessId })}`, okStatuses: [404] });
  const c = body?.companies?.find((x) => x.businessId?.value === businessId);
  return c ? prhReading(c) : null;
}
