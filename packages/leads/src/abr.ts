// Australian company facts from ABN Lookup (the Australian Business
// Register's web services): free, with a GUID the ABR emails after you
// register (admin key slot "abr_guid"). Off without it.
//
// Checked 2026-12-01 against https://abr.business.gov.au/Tools/WebServices
// and https://abr.business.gov.au/Documentation/WebServiceTerms:
//   - JSON (JSONP) services: MatchingNames.aspx?name=&maxResults=&guid=&callback=
//     and AbnDetails.aspx?abn=&guid=&callback=. A bad GUID still answers 200,
//     with Message "The GUID entered is not recognised as a Registered Party".
//   - No published rate limit; climbOS sends one request a second.
//   - Terms: a free, non-exclusive licence under the Web Services Agreement; no
//     implying Commonwealth endorsement; data the ABR withdraws is deleted when
//     asked. The ABN data is published under CC BY 3.0 AU (data.gov.au).
//   - Address is the state and postcode only; no officers, website or industry.
//     A match therefore needs the same name and postcode (registry-match.ts).
// The GUID is a query parameter (the service has no header for it): error
// messages drop queries (adapter.ts withoutQueries) and nothing logs the URL.

import { SourceError, sourceClient, type SourceAdapterInfo, type SourceClient, type SourceClientDeps } from "./intel-sources/adapter";
import type { CompanyFacts, SourceResult } from "./facts";
import { pickRegisterMatch, type MatchCompany, type RegisterCandidate, type RegisterReading } from "./registry-match";

export const ABR: SourceAdapterInfo = {
  id: "abr",
  name: "ABN Lookup (Australian Business Register)",
  homepage: "https://abr.business.gov.au/Tools/WebServices",
  auth: { kind: "key", provider: "abr_guid" },
  rateLimit: { requests: 1, perMs: 1_000, published: "No published limit; climbOS sends one request a second." },
  retry: { attempts: 3, baseMs: 2_000, maxWaitMs: 30_000 },
  cost: "Free with an ABR web services GUID.",
  terms: "ABR Web Services Agreement (free licence; no implied endorsement; withdrawn data deleted when asked). ABN data under CC BY 3.0 AU.",
  attribution: "Source: Australian Business Register (ABR), CC BY 3.0 AU",
  checked: "2026-12-01",
};

export const ABR_JSON = "https://abr.business.gov.au/json";
export const abnUrl = (abn: string) => `https://abr.business.gov.au/ABN/View?abn=${encodeURIComponent(abn)}`;

export const abrClient = (deps: SourceClientDeps = {}): SourceClient => sourceClient(ABR, deps);

/** The JSON inside "callback({...})". */
export function unwrapJsonp(text: string): unknown {
  const s = text.trim();
  const open = s.indexOf("(");
  const close = s.lastIndexOf(")");
  const json = open >= 0 && close > open ? s.slice(open + 1, close) : s;
  try {
    return JSON.parse(json) as unknown;
  } catch {
    throw new SourceError("ABN Lookup sent an answer that couldn't be read.");
  }
}

type AbrName = { Abn?: string; AbnStatus?: string; IsCurrent?: boolean; Name?: string; NameType?: string; Postcode?: string; State?: string; Score?: number };
export type AbrDetails = {
  Abn?: string;
  AbnStatus?: string;
  AbnStatusEffectiveFrom?: string;
  Acn?: string;
  AddressPostcode?: string;
  AddressState?: string;
  BusinessName?: string[];
  EntityName?: string;
  EntityTypeCode?: string;
  EntityTypeName?: string;
  Message?: string;
};

const checkMessage = (body: { Message?: string } | null | undefined) => {
  const m = body?.Message?.trim();
  if (!m) return;
  if (/guid/i.test(m)) throw new SourceError("ABN Lookup refused the GUID.", 403, true);
  if (/no records? found|not found/i.test(m)) return;
  throw new SourceError(`ABN Lookup: ${m.slice(0, 120)}`);
};

export function abrCandidates(body: unknown): (RegisterCandidate & { abn: string })[] {
  const names = ((body as { Names?: AbrName[] })?.Names ?? []).filter((n) => n.Abn && n.Name && n.IsCurrent !== false);
  // One candidate per ABN (an entity can be listed under its entity name and business names).
  const byAbn = new Map<string, RegisterCandidate & { abn: string }>();
  for (const n of names) {
    const prev = byAbn.get(n.Abn!);
    if (prev) prev.otherNames = [...(prev.otherNames ?? []), n.Name!];
    else byAbn.set(n.Abn!, { id: n.Abn!, abn: n.Abn!, name: n.Name!, postcode: n.Postcode ?? null, city: null, active: !/cancel/i.test(n.AbnStatus ?? "") });
  }
  return [...byAbn.values()];
}

export function abrStatus(d: AbrDetails): { status: string; closing: boolean } {
  const s = (d.AbnStatus ?? "").trim();
  if (!s) return { status: "Unknown", closing: false };
  return { status: s, closing: /cancel/i.test(s) };
}

export function parseAbrDetails(d: AbrDetails, at: string, confidence: number): CompanyFacts {
  const abn = d.Abn ?? "";
  const src = { source: "abr" as const, at, url: abnUrl(abn), confidence };
  const facts: CompanyFacts = { registry_ids: { value: { abr: abn }, at } };
  if (d.EntityName?.trim()) facts.legal_name = { ...src, value: d.EntityName.trim() };
  facts.status = { ...src, value: abrStatus(d).status };
  if (d.EntityTypeName?.trim()) facts.legal_form = { ...src, value: d.EntityTypeName.trim(), ...(d.EntityTypeCode ? { code: d.EntityTypeCode } : {}) };
  const office = [d.AddressState, d.AddressPostcode, "AU"].filter((x): x is string => !!x?.trim()).join(", ");
  facts.registered_office = { ...src, value: office };
  facts.country = { ...src, value: "AU" };
  return facts;
}

export function abrReading(d: AbrDetails): RegisterReading {
  const s = abrStatus(d);
  return { status: s.status, closing: s.closing, address: [d.AddressState, d.AddressPostcode].filter(Boolean).join(" ") || null, officers: null, url: abnUrl(d.Abn ?? "") };
}

async function details(abn: string, guid: string, client: SourceClient): Promise<AbrDetails | null> {
  const res = await client.request({ url: `${ABR_JSON}/AbnDetails.aspx?${new URLSearchParams({ abn, callback: "c", guid })}`, accept: "application/javascript, text/javascript, */*" });
  const body = unwrapJsonp(res.body) as AbrDetails;
  checkMessage(body);
  return body.Abn ? body : null;
}

export async function abrLookup(company: MatchCompany, opts: { guid: string; client?: SourceClient; at: string }): Promise<SourceResult | null> {
  if (!company.name?.trim() || !company.postcode?.trim()) return null;
  const client = opts.client ?? abrClient();
  const res = await client.request({ url: `${ABR_JSON}/MatchingNames.aspx?${new URLSearchParams({ name: company.name.slice(0, 160), maxResults: "20", callback: "c", guid: opts.guid })}`, accept: "application/javascript, text/javascript, */*" });
  const body = unwrapJsonp(res.body) as { Message?: string; Names?: AbrName[] };
  checkMessage(body);
  const match = pickRegisterMatch(company, abrCandidates(body));
  if (!match) return null;
  const d = await details(match.candidate.abn, opts.guid, client);
  if (!d) return null;
  return { facts: parseAbrDetails(d, opts.at, match.confidence), id: match.candidate.abn, confidence: match.confidence };
}

export async function abrRead(abn: string, opts: { guid: string; client?: SourceClient }): Promise<RegisterReading | null> {
  if (!/^\d{11}$/.test(abn)) return null;
  const d = await details(abn, opts.guid, opts.client ?? abrClient());
  return d ? abrReading(d) : null;
}
