// Norwegian company facts from Brønnøysundregistrene's Enhetsregisteret
// (the Central Coordinating Register for Legal Entities): free, open, no key.
//
// Checked 2026-12-01 against https://data.brreg.no/enhetsregisteret/api/dokumentasjon/en/index.html:
//   - Search GET /enheter?navn=...&size=n (page size up to 10,000 rows in all);
//     one unit GET /enheter/{orgnr}; roles GET /enheter/{orgnr}/roller.
//   - No key and no published rate limit; climbOS sends one request a second.
//   - Licence: Norwegian Licence for Open Government Data (NLOD 2.0), commercial
//     use allowed with the source credited. Roles name people (and their date
//     of birth): climbOS keeps only the role, with the holder hashed.
// Fields kept: legal name, status (bankrupt, being wound up, deleted), founded,
// industry (NACE), registered office (town, postcode, country), employees as
// registered, the website the register lists, and the number.

import { sourceClient, type SourceAdapterInfo, type SourceClient, type SourceClientDeps } from "./intel-sources/adapter";
import { employeeRange, type CompanyFacts, type SourceResult } from "./facts";
import { officerHash, pickRegisterMatch, type MatchCompany, type RegisterCandidate, type RegisterReading } from "./registry-match";

export const BRREG: SourceAdapterInfo = {
  id: "brreg",
  name: "Brønnøysund Register Centre",
  homepage: "https://data.brreg.no/enhetsregisteret/api/dokumentasjon/en/index.html",
  auth: { kind: "none" },
  rateLimit: { requests: 1, perMs: 1_000, published: "No published limit; climbOS sends one request a second." },
  retry: { attempts: 3, baseMs: 2_000, maxWaitMs: 30_000 },
  cost: "Free, no key.",
  terms: "Norwegian Licence for Open Government Data (NLOD 2.0): reuse, including commercial, with the source credited. Officers' names and dates of birth are never kept.",
  attribution: "Contains data under the Norwegian licence for Open Government data (NLOD) distributed by Brønnøysundregistrene",
  checked: "2026-12-01",
};

export const BRREG_API = "https://data.brreg.no/enhetsregisteret/api";
export const brregUrl = (orgnr: string) => `https://virksomhet.brreg.no/nb/oppslag/enheter/${encodeURIComponent(orgnr)}`;

export const brregClient = (deps: SourceClientDeps = {}): SourceClient => sourceClient(BRREG, deps);

type Address = { adresse?: string[]; postnummer?: string; poststed?: string; land?: string; landkode?: string };
export type BrregUnit = {
  organisasjonsnummer?: string;
  navn?: string;
  hjemmeside?: string;
  forretningsadresse?: Address;
  postadresse?: Address;
  organisasjonsform?: { kode?: string; beskrivelse?: string };
  naeringskode1?: { kode?: string; beskrivelse?: string };
  stiftelsesdato?: string;
  registreringsdatoEnhetsregisteret?: string;
  antallAnsatte?: number;
  harRegistrertAntallAnsatte?: boolean;
  konkurs?: boolean;
  underAvvikling?: boolean;
  underTvangsavviklingEllerTvangsopplosning?: boolean;
  slettedato?: string;
  historiskeNavn?: { navn?: string }[];
};

const titleCase = (s: string) => s.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (_, sep: string, ch: string) => sep + ch.toUpperCase());

/** "Konkurs" style status in English words, and whether it means closing. */
export function brregStatus(u: BrregUnit): { status: string; closing: boolean } {
  if (u.slettedato) return { status: "Deleted", closing: true };
  if (u.konkurs) return { status: "Bankrupt", closing: true };
  if (u.underTvangsavviklingEllerTvangsopplosning) return { status: "Compulsory winding up", closing: true };
  if (u.underAvvikling) return { status: "Being wound up", closing: true };
  return { status: "Active", closing: false };
}

const addressOf = (u: BrregUnit) => u.forretningsadresse ?? u.postadresse;

export function brregCandidates(body: unknown): (RegisterCandidate & { unit: BrregUnit })[] {
  const units = ((body as { _embedded?: { enheter?: BrregUnit[] } })?._embedded?.enheter ?? []).filter((u) => u.organisasjonsnummer && u.navn);
  return units.map((u) => ({
    id: u.organisasjonsnummer!,
    name: u.navn!,
    otherNames: (u.historiskeNavn ?? []).map((h) => h.navn ?? "").filter(Boolean),
    website: u.hjemmeside ?? null,
    postcode: addressOf(u)?.postnummer ?? null,
    city: addressOf(u)?.poststed ?? null,
    active: !brregStatus(u).closing,
    unit: u,
  }));
}

export function parseBrregUnit(u: BrregUnit, at: string, confidence: number): CompanyFacts {
  const id = u.organisasjonsnummer ?? "";
  const src = { source: "brreg" as const, at, url: brregUrl(id), confidence };
  const facts: CompanyFacts = { registry_ids: { value: { brreg: id }, at } };
  if (u.navn?.trim()) facts.legal_name = { ...src, value: u.navn.trim() };
  facts.status = { ...src, value: brregStatus(u).status };
  const founded = u.stiftelsesdato ?? u.registreringsdatoEnhetsregisteret;
  if (founded && /^\d{4}-\d{2}-\d{2}$/.test(founded)) facts.founded = { ...src, value: founded, year: Number(founded.slice(0, 4)) };
  if (u.naeringskode1?.kode) facts.industry = { ...src, value: `${u.naeringskode1.beskrivelse ?? "NACE"} (NACE ${u.naeringskode1.kode})` };
  if (u.organisasjonsform?.beskrivelse) facts.legal_form = { ...src, value: u.organisasjonsform.beskrivelse, ...(u.organisasjonsform.kode ? { code: u.organisasjonsform.kode } : {}) };
  const a = addressOf(u);
  const office = a ? [a.poststed ? titleCase(a.poststed) : null, a.postnummer, a.landkode ?? a.land].filter((x): x is string => !!x?.trim()).join(", ") : "";
  if (office) facts.registered_office = { ...src, value: office };
  if (a?.landkode || a?.land) facts.country = { ...src, value: a.landkode ?? a.land! };
  if (u.harRegistrertAntallAnsatte && typeof u.antallAnsatte === "number" && u.antallAnsatte > 0) {
    const r = employeeRange(u.antallAnsatte);
    facts.employees = { ...src, value: r.label, count: u.antallAnsatte, min: r.min, max: r.max };
  }
  return facts;
}

type BrregRole = { type?: { kode?: string; beskrivelse?: string }; person?: { navn?: { fornavn?: string; mellomnavn?: string; etternavn?: string } }; enhet?: { organisasjonsnummer?: string; navn?: string[] }; fratraadt?: boolean; avregistrert?: boolean };

/** Roles held now, each as "CODE:hash of the holder" (people and companies alike; names never kept). */
export function brregOfficers(body: unknown, orgnr: string): string[] {
  const out = new Set<string>();
  for (const g of (body as { rollegrupper?: { roller?: BrregRole[] }[] })?.rollegrupper ?? []) {
    for (const r of g.roller ?? []) {
      if (r.fratraadt || r.avregistrert || !r.type?.kode) continue;
      const n = r.person?.navn;
      const holder = n ? [n.fornavn, n.mellomnavn, n.etternavn].filter(Boolean).join(" ") : (r.enhet?.organisasjonsnummer ?? r.enhet?.navn?.join(" ") ?? "");
      if (!holder.trim()) continue;
      out.add(`${r.type.kode}:${officerHash(orgnr, holder)}`);
    }
  }
  return [...out].sort();
}

const ROLE_NAMES: Record<string, string> = {
  DAGL: "CEO (daglig leder)",
  LEDE: "Chair of the board",
  NEST: "Deputy chair",
  MEDL: "Board member",
  VARA: "Deputy board member",
  REVI: "Auditor",
  REGN: "Accountant",
  KONT: "Contact person",
  DTPR: "Partner",
  DTSO: "Partner",
  INNH: "Owner",
  FFØR: "Business manager",
};
export const brregRole = (code: string) => ROLE_NAMES[code] ?? code;

export function brregReading(u: BrregUnit, officers: string[] | null): RegisterReading {
  const a = addressOf(u);
  const s = brregStatus(u);
  return {
    status: s.status,
    closing: s.closing,
    address: a ? [[a.postnummer, a.poststed ? titleCase(a.poststed) : null].filter(Boolean).join(" "), a.landkode].filter(Boolean).join(", ") || null : null,
    officers,
    url: brregUrl(u.organisasjonsnummer ?? ""),
  };
}

/** Looks the company up by name; null without a sure match (see registry-match.ts). */
export async function brregLookup(company: MatchCompany, opts: { client?: SourceClient; at: string }): Promise<SourceResult | null> {
  if (!company.name?.trim()) return null;
  const client = opts.client ?? brregClient();
  const { body } = await client.json({ url: `${BRREG_API}/enheter?${new URLSearchParams({ navn: company.name.slice(0, 160), size: "20" })}` });
  const match = pickRegisterMatch(company, brregCandidates(body));
  if (!match) return null;
  return { facts: parseBrregUnit(match.candidate.unit, opts.at, match.confidence), id: match.candidate.id, confidence: match.confidence };
}

/** Today's reading for change detection: the unit and its roles (two requests). Null when the number is gone. */
export async function brregRead(orgnr: string, opts: { client?: SourceClient }): Promise<RegisterReading | null> {
  if (!/^\d{9}$/.test(orgnr)) return null;
  const client = opts.client ?? brregClient();
  const unit = await client.json<BrregUnit>({ url: `${BRREG_API}/enheter/${orgnr}`, okStatuses: [404, 410] });
  if (unit.status === 410) return { status: "Deleted", closing: true, address: null, officers: null, url: brregUrl(orgnr) };
  if (!unit.body) return null;
  const roles = await client.json({ url: `${BRREG_API}/enheter/${orgnr}/roller`, okStatuses: [404] });
  return brregReading(unit.body, roles.body ? brregOfficers(roles.body, orgnr) : null);
}
