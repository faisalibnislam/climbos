// Hunter (hunter.io API v2): email finder and verifier, as a step of the email
// waterfall after the free guesses and Reacher (docs/intelligence-plan.md, step 5).
// Everything it returns is labelled provider-reported: Hunter's own verdict, not
// a check climbOS made. Off until the admin sets the "hunter" key, and the worker
// stops at the monthly credit cap (platform setting hunter_monthly_cap_credits).
//
// Checked 2026-12-01 against https://hunter.io/api-documentation/v2,
// https://hunter.io/pricing and https://hunter.io/terms-of-service:
//   - Finder GET /v2/email-finder (domain, first_name, last_name or full_name);
//     data.email, data.score (0-100), data.verification.status (valid,
//     accept_all, unknown). 1 credit per email found, none when nothing is found.
//   - Verifier GET /v2/email-verifier (email); data.status valid, invalid,
//     accept_all, webmail, disposable, unknown; 0.5 credit, free for unknown and
//     disposable. 202 means "still checking": ask again (counts once). 222: the
//     mail server answered oddly, try later.
//   - Limits: finder 15/s and 500/min, verifier 10/s and 300/min. 403 is the
//     rate limit, 429 the plan's credits used up, 451 the person asked not to be
//     processed (we drop them).
//   - Free plan 50 credits a month; Starter $49 (2,000), Growth $149 (10,000).
//   - Terms: the customer is an independent controller under GDPR; no building a
//     competing service. Nothing on caching; we keep only the address and verdict
//     on the contact, as with every other email source.
// The key goes in the X-API-KEY header, never in the address (so it isn't logged).

import { SourceError, sourceClient, type SourceAdapterInfo, type SourceClient, type SourceClientDeps } from "./adapter";
import type { EmailFinding } from "../waterfall";

export const HUNTER: SourceAdapterInfo = {
  id: "hunter",
  name: "Hunter",
  homepage: "https://hunter.io",
  auth: { kind: "key", provider: "hunter" },
  rateLimit: { requests: 5, perMs: 1_000, published: "Finder 15 a second and 500 a minute; verifier 10 a second and 300 a minute." },
  retry: { attempts: 3, baseMs: 2_000, maxWaitMs: 20_000 },
  cost: "Free plan 50 credits a month, then from $49 a month for 2,000. 1 credit per email found (none when not found), 0.5 per verification.",
  terms: "The team is the data controller (GDPR). No competing service. Results kept as the contact's email and its verdict only.",
  attribution: "Email from Hunter (provider-reported)",
  checked: "2026-12-01",
};

export const HUNTER_API = "https://api.hunter.io/v2";

/** Credits a call costs, as Hunter bills it. */
export const HUNTER_FIND_CREDITS = 1;
export const HUNTER_VERIFY_CREDITS = 0.5;

type FinderBody = { data?: { email?: string | null; score?: number | null; verification?: { status?: string | null; date?: string | null } | null; accept_all?: boolean | null; provenance?: string | null } | null };
type VerifierBody = { data?: { status?: string | null; score?: number | null; accept_all?: boolean | null; email?: string | null } | null };

export type HunterResult = { finding: EmailFinding | null; credits: number; optedOut?: boolean };

export function hunterClient(deps: SourceClientDeps = {}): SourceClient {
  return sourceClient(HUNTER, deps);
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Hunter's verdict in contacts.email_status words. */
export function hunterStatus(status: string | null | undefined): EmailFinding["status"] {
  switch (status) {
    case "valid":
      return "valid";
    case "invalid":
    case "disposable":
      return "invalid";
    case "accept_all":
    case "webmail":
      return "risky";
    default:
      return "unverified";
  }
}

/** Finds a person's work email. Null finding when Hunter has none (no credit spent). */
export async function hunterFindEmail(
  input: { domain: string; first: string; last: string | null; fullName: string },
  opts: { key: string; client: SourceClient },
): Promise<HunterResult> {
  const p = new URLSearchParams({ domain: input.domain });
  if (input.last) {
    p.set("first_name", input.first);
    p.set("last_name", input.last);
  } else p.set("full_name", input.fullName);
  const { status, body } = await opts.client.json<FinderBody>({ url: `${HUNTER_API}/email-finder?${p}`, headers: { "X-API-KEY": opts.key }, okStatuses: [404, 451] });
  if (status === 451) return { finding: null, credits: 0, optedOut: true };
  const email = body?.data?.email?.trim().toLowerCase();
  if (status === 404 || !email || !EMAIL.test(email)) return { finding: null, credits: 0 };
  const score = typeof body?.data?.score === "number" ? Math.min(100, Math.max(0, body.data.score)) : null;
  const verdict = body?.data?.verification?.status ?? (body?.data?.accept_all ? "accept_all" : null);
  return {
    finding: {
      address: email,
      status: hunterStatus(verdict),
      source: "hunter",
      confidence: score === null ? 0.5 : Math.round(score) / 100,
      catchAll: verdict === "accept_all" ? true : null,
    },
    credits: HUNTER_FIND_CREDITS,
  };
}

/** Verifies one address. Polls while Hunter answers 202 (counted once by Hunter). */
export async function hunterVerifyEmail(email: string, opts: { key: string; client: SourceClient; sleep?: (ms: number) => Promise<void>; polls?: number }): Promise<HunterResult> {
  if (!EMAIL.test(email)) throw new SourceError("Not an email address.");
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let i = 0; i <= (opts.polls ?? 2); i += 1) {
    const { status, body } = await opts.client.json<VerifierBody>({ url: `${HUNTER_API}/email-verifier?${new URLSearchParams({ email })}`, headers: { "X-API-KEY": opts.key }, okStatuses: [451] });
    if (status === 451) return { finding: null, credits: 0, optedOut: true };
    if (status === 202 || status === 222) {
      await sleep(5_000);
      continue;
    }
    const verdict = body?.data?.status ?? null;
    const score = typeof body?.data?.score === "number" ? Math.min(100, Math.max(0, body.data.score)) : null;
    const free = verdict === "unknown" || verdict === "disposable" || verdict === null;
    return {
      finding: { address: email.toLowerCase(), status: hunterStatus(verdict), source: "hunter", confidence: score === null ? 0.5 : Math.round(score) / 100, catchAll: verdict === "accept_all" ? true : null },
      credits: free ? 0 : HUNTER_VERIFY_CREDITS,
    };
  }
  return { finding: { address: email.toLowerCase(), status: "unverified", source: "hunter", confidence: 0.3, catchAll: null }, credits: 0 };
}

/** Whether a call that may cost `credits` still fits under the monthly cap. */
export const hunterFits = (spent: number, cap: number, credits = HUNTER_FIND_CREDITS) => cap > 0 && spent + credits <= cap;
