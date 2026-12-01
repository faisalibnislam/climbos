// More pay-per-use email finders for the waterfall (1.1.02): Tomba, Snov.io and
// People Data Labs. Each runs after Hunter and only while nothing verified has
// been found; each has its own key slot, switch and monthly credit cap
// (platform settings tomba_ / snov_ / pdl_monthly_cap_credits), and what each
// returns is labelled provider-reported. People Data Labs also gives company
// facts (lowest priority, provider-reported).
//
// Tomba, checked 2026-12-01 (https://docs.tomba.io/api/finder, /api/verifier,
// https://tomba.io/pricing, https://tomba.io/legal/api-terms):
//   - GET /v1/email-finder?domain=&first_name=&last_name= (or full_name) and
//     GET /v1/email-verifier?email=, headers X-Tomba-Key and X-Tomba-Secret
//     (admin slot "tomba", pasted as key:secret).
//   - Finder: data.email (null when none), data.score, data.verification.status,
//     data.accept_all. Verifier: data.email.status, .result, .score, .accept_all,
//     .disposable, .webmail.
//   - Free plan 25 searches a month (1 a second, 2 a minute, 5 a day for the
//     finder); Basic $49 for 2,500. The credit cost per call isn't published, so
//     climbOS counts every call as one credit against its cap.
//   - API terms: for your own internal business purposes; contact data refreshed
//     or purged at least every 12 months and deleted within 90 days of ending the
//     subscription; Tomba credited where its data is shown (the provider-reported
//     label names it). No resale or competing dataset.
// Snov.io, checked 2026-12-01 (https://snov.io/api, https://snov.io/pricing,
// https://snov.io/terms-and-conditions):
//   - OAuth: POST /v1/oauth/access_token (client_credentials; slot "snov", pasted
//     as client_id:client_secret), a Bearer token for an hour.
//   - Finder (v2, asynchronous): POST /v2/emails-by-domain-by-name/start
//     {rows:[{first_name,last_name,domain}]} -> data.task_hash; GET
//     /v2/emails-by-domain-by-name/result?task_hash= -> status (completed,
//     in_progress, not_enough_credits), data[].result[] {email, smtp_status
//     valid|unknown, unknown_status_reason catchall|...}.
//   - Verifier (v2): POST /v2/email-verification/start {emails:[...]} and
//     GET /v2/email-verification/result -> data[].result.smtp_status
//     valid|not_valid|unknown.
//   - 60 requests a minute. The finder costs 1 credit per email found (valid or
//     unknown), a verification 1 credit. The API needs a paid plan (Starter $39
//     for 1,000 credits); the free trial has no API.
//   - Terms: lead generation is the stated purpose; no reselling; the team needs
//     a lawful basis (GDPR). No attribution rule; labelled provider-reported anyway.
// People Data Labs, checked 2026-12-01 (https://docs.peopledatalabs.com,
// https://www.peopledatalabs.com/pricing):
//   - GET /v5/person/enrich and /v5/company/enrich, header X-Api-Key (slot "pdl").
//     200 on a match, 404 when none; billed per match only. min_likelihood 6.
//   - Free plan 100 person and 100 company matches a month, with contact fields
//     (emails, phones) withheld: on it the person enrichment rarely gives an email,
//     and climbOS only takes a real address. Person 100 a minute free, company 10.
//   - Terms (PDL's data licence as published by a reseller; PDL's own pages need
//     JavaScript and couldn't be read): own internal business purposes; no resale,
//     no competing product; honour opt-outs and deletion requests.

import { SourceError, sourceClient, type SourceAdapterInfo, type SourceClient, type SourceClientDeps } from "./adapter";
import { employeeRange, type CompanyFacts } from "../facts";
import type { EmailFinding } from "../waterfall";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const clamp = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : null);

/** One provider call's outcome: a finding (or none), the credits it used, and whether the person asked not to be processed. */
export type ProviderEmailResult = { finding: EmailFinding | null; credits: number; optedOut?: boolean };
export type FinderInput = { domain: string; first: string; last: string | null; fullName: string };

// ---------------------------------------------------------------- Tomba

export const TOMBA: SourceAdapterInfo = {
  id: "tomba",
  name: "Tomba",
  homepage: "https://tomba.io",
  auth: { kind: "key", provider: "tomba" },
  rateLimit: { requests: 1, perMs: 1_000, published: "Free plan: finder 1 a second, 2 a minute, 5 a day; Basic 3 a second, 50 a minute, 500 a day." },
  retry: { attempts: 2, baseMs: 2_000, maxWaitMs: 20_000 },
  cost: "Free plan 25 searches a month; Basic $49 a month for 2,500 searches and 2,500 verifications. climbOS counts every call as one credit.",
  terms: "Own internal business use; contact data refreshed or purged every 12 months, deleted within 90 days of cancelling; credited as the source. No resale.",
  attribution: "Email from Tomba (provider-reported)",
  checked: "2026-12-01",
};
export const TOMBA_API = "https://api.tomba.io/v1";
export const tombaClient = (deps: SourceClientDeps = {}): SourceClient => sourceClient(TOMBA, deps);

/** "key:secret" from the admin slot; null when it isn't that shape. */
export function parseTombaKey(raw: string | null | undefined): { key: string; secret: string } | null {
  const s = (raw ?? "").trim();
  const i = s.indexOf(":");
  if (i < 1 || i === s.length - 1) return null;
  return { key: s.slice(0, i), secret: s.slice(i + 1) };
}

/** Tomba's and Snov's verdict words in contacts.email_status words. */
export function providerStatus(status: string | null | undefined, result?: string | null): EmailFinding["status"] {
  const s = (status ?? "").toLowerCase();
  const r = (result ?? "").toLowerCase();
  if (s === "valid" || r === "deliverable") return "valid";
  if (s === "invalid" || s === "not_valid" || s === "disposable" || r === "undeliverable") return "invalid";
  if (s === "accept_all" || s === "webmail" || s === "risky" || r === "risky") return "risky";
  return "unverified";
}

type TombaFinder = { data?: { email?: string | null; score?: number | null; accept_all?: boolean | null; verification?: { status?: string | null } | null } | null };
type TombaVerifier = { data?: { email?: { email?: string; status?: string | null; result?: string | null; score?: number | null; accept_all?: boolean | null; disposable?: boolean | null } | null } | null };

const tombaHeaders = (k: { key: string; secret: string }) => ({ "X-Tomba-Key": k.key, "X-Tomba-Secret": k.secret });

/** Tomba's answer as JSON; a refused key ("authentication_failed", sent as a 400) throws a refusal. */
function tombaBody<T>(text: string, status: number): T | null {
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    if (status < 400) throw new SourceError("Tomba sent an answer that isn't JSON.", status);
  }
  const type = (body as { errors?: { type?: string } } | null)?.errors?.type ?? "";
  if (/authentication|unauthori[sz]ed|forbidden/i.test(type)) throw new SourceError("Tomba refused the key.", status, true);
  if (/limit|quota|credit/i.test(type)) throw new SourceError("Tomba's limit is reached.", status, true);
  return status >= 400 ? null : (body as T);
}

export async function tombaFindEmail(input: FinderInput, opts: { key: { key: string; secret: string }; client: SourceClient }): Promise<ProviderEmailResult> {
  const p = new URLSearchParams({ domain: input.domain });
  if (input.last) {
    p.set("first_name", input.first);
    p.set("last_name", input.last);
  } else p.set("full_name", input.fullName);
  // 400 "unknown_record" (a webmail or throwaway domain) and 422 (no name) are answers, not failures;
  // a bad key is a 400 too ("authentication_failed"), which stops Tomba for the run.
  const res = await opts.client.request({ url: `${TOMBA_API}/email-finder?${p}`, headers: tombaHeaders(opts.key), okStatuses: [400, 404, 422] });
  const status = res.status;
  const body = tombaBody<TombaFinder>(res.body, status);
  const email = body?.data?.email?.trim().toLowerCase();
  if (status >= 400 || !email || !EMAIL.test(email)) return { finding: null, credits: status >= 400 ? 0 : 1 };
  const verdict = body?.data?.verification?.status ?? (body?.data?.accept_all ? "accept_all" : null);
  const score = clamp(body?.data?.score);
  return {
    finding: { address: email, status: providerStatus(verdict), source: "tomba", confidence: score === null ? 0.5 : Math.round(score) / 100, catchAll: body?.data?.accept_all ?? (verdict === "accept_all" ? true : null) },
    credits: 1,
  };
}

export async function tombaVerifyEmail(email: string, opts: { key: { key: string; secret: string }; client: SourceClient }): Promise<ProviderEmailResult> {
  if (!EMAIL.test(email)) throw new SourceError("Not an email address.");
  const res = await opts.client.request({ url: `${TOMBA_API}/email-verifier?${new URLSearchParams({ email })}`, headers: tombaHeaders(opts.key), okStatuses: [400, 422] });
  const body = res.status >= 400 ? (tombaBody<TombaVerifier>(res.body, res.status), null) : tombaBody<TombaVerifier>(res.body, res.status);
  if (!body) return { finding: null, credits: 0 };
  const e = body?.data?.email;
  if (!e) return { finding: null, credits: 1 };
  const score = clamp(e.score);
  const status = e.disposable ? "invalid" : providerStatus(e.status, e.result);
  return { finding: { address: email.toLowerCase(), status, source: "tomba", confidence: score === null ? 0.5 : Math.round(score) / 100, catchAll: e.accept_all ?? null }, credits: 1 };
}

// ---------------------------------------------------------------- Snov.io

export const SNOV: SourceAdapterInfo = {
  id: "snov",
  name: "Snov.io",
  homepage: "https://snov.io/api",
  auth: { kind: "key", provider: "snov" },
  rateLimit: { requests: 1, perMs: 1_000, published: "60 requests a minute." },
  retry: { attempts: 2, baseMs: 2_000, maxWaitMs: 20_000 },
  cost: "API on paid plans only: Starter $39 a month for 1,000 credits. 1 credit per email found (valid or unknown), 1 per verification.",
  terms: "For lead generation; no reselling; the team needs a lawful basis under GDPR. Labelled provider-reported.",
  attribution: "Email from Snov.io (provider-reported)",
  checked: "2026-12-01",
};
export const SNOV_API = "https://api.snov.io";
export const snovClient = (deps: SourceClientDeps = {}): SourceClient => sourceClient(SNOV, deps);

export const parseSnovKey = (raw: string | null | undefined): { clientId: string; clientSecret: string } | null => {
  const k = parseTombaKey(raw);
  return k ? { clientId: k.key, clientSecret: k.secret } : null;
};

/** A Bearer token, kept until a minute before it expires. */
export function snovToken(creds: { clientId: string; clientSecret: string }, client: SourceClient, now: () => number = Date.now): () => Promise<string> {
  let token: { value: string; until: number } | null = null;
  return async () => {
    if (token && token.until > now()) return token.value;
    const { body } = await client.json<{ access_token?: string; expires_in?: number }>({
      url: `${SNOV_API}/v1/oauth/access_token`,
      method: "POST",
      contentType: "application/x-www-form-urlencoded",
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: creds.clientId, client_secret: creds.clientSecret }).toString(),
    });
    if (!body?.access_token) throw new SourceError("Snov.io refused the client ID and secret.", 401, true);
    token = { value: body.access_token, until: now() + Math.max(60, (body.expires_in ?? 3600) - 60) * 1000 };
    return token.value;
  };
}

type SnovStart = { data?: { task_hash?: string } };
type SnovFinderResult = { status?: string; data?: { result?: { email?: string; smtp_status?: string; unknown_status_reason?: string; is_disposable?: boolean }[] }[] };
type SnovVerifyResult = { status?: string; data?: { email?: string; result?: { smtp_status?: string; unknown_status_reason?: string; is_disposable?: boolean } }[] };

/** Starts a Snov.io task and polls its result (every 2 s, at most `polls` times). */
async function snovTask<T extends { status?: string }>(path: string, payload: unknown, opts: { token: () => Promise<string>; client: SourceClient; sleep?: (ms: number) => Promise<void>; polls?: number }): Promise<T | null> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const auth = { Authorization: `Bearer ${await opts.token()}` };
  const { body: started } = await opts.client.json<SnovStart>({ url: `${SNOV_API}${path}/start`, method: "POST", contentType: "application/json", body: JSON.stringify(payload), headers: auth });
  const hash = started?.data?.task_hash;
  if (!hash) throw new SourceError("Snov.io didn't start the lookup.");
  for (let i = 0; i < (opts.polls ?? 10); i += 1) {
    await sleep(2_000);
    const { body } = await opts.client.json<T>({ url: `${SNOV_API}${path}/result?${new URLSearchParams({ task_hash: hash })}`, headers: auth });
    if (body?.status === "not_enough_credits") throw new SourceError("Snov.io has no credits left.", 402, true);
    if (body?.status === "completed") return body;
  }
  return null;
}

export async function snovFindEmail(input: FinderInput, opts: { token: () => Promise<string>; client: SourceClient; sleep?: (ms: number) => Promise<void>; polls?: number }): Promise<ProviderEmailResult> {
  if (!input.last) return { finding: null, credits: 0 };
  const r = await snovTask<SnovFinderResult>("/v2/emails-by-domain-by-name", { rows: [{ first_name: input.first, last_name: input.last, domain: input.domain }] }, opts);
  const found = (r?.data ?? []).flatMap((d) => d.result ?? []).filter((x) => x.email && EMAIL.test(x.email) && !x.is_disposable);
  if (!found.length) return { finding: null, credits: 0 };
  const best = found.find((x) => x.smtp_status === "valid") ?? found[0]!;
  const catchAll = best.unknown_status_reason === "catchall";
  return {
    finding: { address: best.email!.toLowerCase(), status: best.smtp_status === "valid" ? "valid" : catchAll ? "risky" : "unverified", source: "snov", confidence: best.smtp_status === "valid" ? 0.85 : 0.5, catchAll: catchAll ? true : null },
    // Billed per email returned with a valid or unknown status.
    credits: found.length,
  };
}

export async function snovVerifyEmail(email: string, opts: { token: () => Promise<string>; client: SourceClient; sleep?: (ms: number) => Promise<void>; polls?: number }): Promise<ProviderEmailResult> {
  if (!EMAIL.test(email)) throw new SourceError("Not an email address.");
  const r = await snovTask<SnovVerifyResult>("/v2/email-verification", { emails: [email] }, opts);
  const v = r?.data?.find((d) => d.email?.toLowerCase() === email.toLowerCase())?.result;
  if (!v) return { finding: null, credits: r ? 1 : 0 };
  const catchAll = v.unknown_status_reason === "catchall";
  const status = v.is_disposable ? "invalid" : v.smtp_status === "not_valid" ? "invalid" : v.smtp_status === "valid" ? "valid" : catchAll ? "risky" : "unverified";
  return { finding: { address: email.toLowerCase(), status, source: "snov", confidence: status === "valid" ? 0.85 : 0.5, catchAll: catchAll ? true : null }, credits: 1 };
}

// ---------------------------------------------------------------- People Data Labs

export const PDL: SourceAdapterInfo = {
  id: "pdl",
  name: "People Data Labs",
  homepage: "https://docs.peopledatalabs.com",
  auth: { kind: "key", provider: "pdl" },
  rateLimit: { requests: 1, perMs: 6_000, published: "Free: person 100 a minute, company 10 a minute; paid 1,000 a minute." },
  retry: { attempts: 2, baseMs: 6_000, maxWaitMs: 30_000 },
  cost: "Free plan 100 person and 100 company matches a month (contact fields withheld); Pro from $98 a month. Billed per match only.",
  terms: "Own internal business purposes; no resale or competing product; opt-outs and deletion requests honoured. Labelled provider-reported.",
  attribution: "From People Data Labs (provider-reported)",
  checked: "2026-12-01",
};
export const PDL_API = "https://api.peopledatalabs.com/v5";
export const pdlClient = (deps: SourceClientDeps = {}): SourceClient => sourceClient(PDL, deps);
/** PDL's likelihood (1-10) below which a match isn't taken. */
export const PDL_MIN_LIKELIHOOD = 6;

type PdlPerson = { status?: number; likelihood?: number; data?: { work_email?: unknown; emails?: unknown; job_company_website?: unknown } | null };

/** A real work email from PDL at the company's domain (the free plan withholds addresses: those give nothing). */
export async function pdlFindEmail(input: FinderInput & { companyName?: string | null }, opts: { key: string; client: SourceClient }): Promise<ProviderEmailResult> {
  const p = new URLSearchParams({ min_likelihood: String(PDL_MIN_LIKELIHOOD), company: input.domain });
  if (input.last) {
    p.set("first_name", input.first);
    p.set("last_name", input.last);
  } else p.set("name", input.fullName);
  const { status, body } = await opts.client.json<PdlPerson>({ url: `${PDL_API}/person/enrich?${p}`, headers: { "X-Api-Key": opts.key }, okStatuses: [404] });
  if (status !== 200 || !body?.data) return { finding: null, credits: 0 };
  const domain = input.domain.toLowerCase().replace(/^www\./, "");
  const candidates = [body.data.work_email, ...(Array.isArray(body.data.emails) ? body.data.emails.map((e) => (e as { address?: unknown })?.address) : [])]
    .filter((e): e is string => typeof e === "string" && EMAIL.test(e))
    .map((e) => e.toLowerCase());
  const email = candidates.find((e) => e.endsWith(`@${domain}`));
  // A match is billed whether or not it carries an address.
  if (!email) return { finding: null, credits: 1 };
  const likelihood = typeof body.likelihood === "number" ? body.likelihood : PDL_MIN_LIKELIHOOD;
  return { finding: { address: email, status: "unverified", source: "pdl", confidence: Math.min(0.8, likelihood / 12), catchAll: null }, credits: 1 };
}

type PdlCompany = { status?: number; likelihood?: number; name?: string; website?: string; size?: string; employee_count?: number; founded?: number; industry?: string; linkedin_url?: string; location?: { country?: string; locality?: string } | null };

/** Company facts from PDL (provider-reported, lowest priority): size, founded, industry, country. Null without a match. */
export async function pdlCompanyFacts(website: string, opts: { key: string; client: SourceClient; at: string }): Promise<{ facts: CompanyFacts; credits: number } | null> {
  const { status, body } = await opts.client.json<PdlCompany>({ url: `${PDL_API}/company/enrich?${new URLSearchParams({ website, min_likelihood: String(PDL_MIN_LIKELIHOOD) })}`, headers: { "X-Api-Key": opts.key }, okStatuses: [404] });
  if (status !== 200 || !body) return null;
  const confidence = Math.min(0.7, (body.likelihood ?? PDL_MIN_LIKELIHOOD) / 12);
  const src = { source: "pdl" as const, at: opts.at, confidence };
  const facts: CompanyFacts = {};
  if (typeof body.employee_count === "number" && body.employee_count > 0) {
    const r = employeeRange(body.employee_count);
    facts.employees = { ...src, value: r.label, count: body.employee_count, min: r.min, max: r.max };
  }
  if (typeof body.founded === "number" && body.founded > 1700 && body.founded <= new Date(opts.at).getUTCFullYear()) facts.founded = { ...src, value: String(body.founded), year: body.founded };
  if (body.industry?.trim()) facts.industry = { ...src, value: body.industry.trim() };
  if (body.location?.country?.trim()) facts.country = { ...src, value: body.location.country.trim() };
  return { facts, credits: 1 };
}

/** Whether a call that may cost `credits` still fits under a monthly cap. */
export const capFits = (spent: number, cap: number, credits = 1) => cap > 0 && spent + credits <= cap;
