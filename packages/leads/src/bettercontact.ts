// Client for BetterContact (https://bettercontact.rocks), a paid waterfall
// that checks many email and phone sources for one person. Only called when
// the free steps found nothing verified, the workspace allows paid lookups
// and its monthly cap has room. Each call costs credits.
//
// API checked 2026-11-29 against https://doc.bettercontact.rocks/api-reference/endpoint/create.md
// (POST /async), https://doc.bettercontact.rocks/api-reference/endpoint/get.md
// (GET /async/{id}) and https://doc.bettercontact.rocks/api-reference/credits.md.
// Base https://app.bettercontact.rocks/api/v2, key in the X-API-Key header.
// A POST is not idempotent: retrying one that succeeded charges again, so
// this client never retries it.
//
// Still open after reading the docs (kept for the log and the admin page):
export const BETTERCONTACT_UNVERIFIED: readonly string[] = [
  "status 'on_hold' is listed but not explained; treated as still running",
  "catch_all emails are charged only when catch-all verification is off on the account",
] as const;

export type BetterContactInput = {
  firstName: string;
  lastName: string;
  companyName?: string | null;
  companyDomain?: string | null;
  linkedinUrl?: string | null;
};

export type BetterContactOptions = {
  apiKey: string;
  fetch?: typeof fetch;
  baseUrl?: string;
  enrichPhone?: boolean;
  pollIntervalMs?: number;
  maxWaitMs?: number;
  sleep?: (ms: number) => Promise<void>;
};

export type BetterContactResult = {
  found: boolean;
  email: string | null;
  /** In climbOS words; null when no email came back. */
  emailStatus: "valid" | "risky" | "invalid" | null;
  rawEmailStatus: string | null;
  phone: string | null;
  /** The waterfall vendor that found the email (contact_email_address_provider). */
  provider: string | null;
  /** As BetterContact reports it; null if it didn't say. */
  creditsConsumed: number | null;
  /** Behaviour the docs leave open (see BETTERCONTACT_UNVERIFIED). */
  unverifiedFields: readonly string[];
};

export class BetterContactError extends Error {
  override name = "BetterContactError";
}

const DEFAULT_BASE = "https://app.bettercontact.rocks/api/v2";

// contact_email_address_status: deliverable, catch_all, catch_all_safe,
// catch_all_not_safe, undeliverable, not_found (the catch_all_safe/_not_safe
// pair only with the catch-all add-on). checked 2026-11-29 against
// https://doc.bettercontact.rocks/api-reference/endpoint/get.md
function mapStatus(raw: string | null): BetterContactResult["emailStatus"] {
  if (!raw) return null;
  const s = raw.toLowerCase();
  if (s === "deliverable") return "valid";
  if (s === "undeliverable" || s === "not_found") return "invalid";
  return "risky"; // catch_all, catch_all_safe, catch_all_not_safe, anything new
}

/** ApiError carries its text in `error` or `message`. */
async function errorText(res: Response): Promise<string> {
  try {
    const j = (await res.json()) as Record<string, unknown>;
    const t = typeof j.message === "string" ? j.message : typeof j.error === "string" ? j.error : "";
    return t.slice(0, 200);
  } catch {
    return "";
  }
}

async function call(doFetch: typeof fetch, url: string, apiKey: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await doFetch(url, {
      ...init,
      headers: { "X-API-Key": apiKey, "content-type": "application/json", accept: "application/json" },
    });
  } catch (e) {
    throw new BetterContactError(`Couldn't reach BetterContact: ${(e as Error).message}`);
  }
  // 202 (still running) is ok too; callers branch on `status`, not the HTTP code.
  if (res.status === 401 || res.status === 403) throw new BetterContactError("BetterContact refused the API key.");
  if (res.status === 402) {
    // No credits left, or a requested add-on (phone, catch-all) isn't on the plan.
    const text = await errorText(res);
    throw new BetterContactError(
      /credit/i.test(text) || !text ? "The BetterContact account is out of credits." : "The BetterContact plan doesn't include that add-on.",
    );
  }
  if (res.status === 406) throw new BetterContactError("BetterContact doesn't know that lookup id.");
  if (!res.ok) throw new BetterContactError(`BetterContact answered ${res.status}.`);
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    throw new BetterContactError("BetterContact's answer wasn't JSON.");
  }
}

export async function betterContactEnrich(input: BetterContactInput, opts: BetterContactOptions): Promise<BetterContactResult> {
  if (!opts.apiKey) throw new BetterContactError("No BetterContact API key.");
  // first_name and last_name are required, plus company or company_domain.
  if (!input.firstName || !input.lastName || !(input.companyDomain || input.companyName)) {
    throw new BetterContactError("A lookup needs a first and last name plus the company name or website.");
  }
  const doFetch = opts.fetch ?? globalThis.fetch;
  const base = (opts.baseUrl ?? DEFAULT_BASE).replace(/\/+$/, "");
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const started = await call(doFetch, `${base}/async`, opts.apiKey, {
    method: "POST",
    body: JSON.stringify({
      data: [
        {
          first_name: input.firstName,
          last_name: input.lastName,
          company: input.companyName ?? undefined,
          company_domain: input.companyDomain ?? undefined,
          linkedin_url: input.linkedinUrl ?? undefined,
        },
      ],
      enrich_email_address: true,
      enrich_phone_number: opts.enrichPhone ?? false,
    }),
  });
  const id = typeof started.id === "string" || typeof started.id === "number" ? String(started.id) : null;
  if (!id) throw new BetterContactError("BetterContact didn't return a lookup id.");

  const deadline = Date.now() + (opts.maxWaitMs ?? 120_000);
  for (;;) {
    await sleep(opts.pollIntervalMs ?? 5_000);
    const r = await call(doFetch, `${base}/async/${encodeURIComponent(id)}`, opts.apiKey);
    const status = String(r.status ?? "").toLowerCase();
    // status: processing | on_hold | terminated; data[] only once terminated.
    if (status === "terminated") {
      const row = (Array.isArray(r.data) ? r.data[0] : null) as Record<string, unknown> | null;
      const email = typeof row?.contact_email_address === "string" && row.contact_email_address ? row.contact_email_address.toLowerCase() : null;
      const rawStatus = typeof row?.contact_email_address_status === "string" ? row.contact_email_address_status : null;
      const emailStatus = email ? mapStatus(rawStatus) : null;
      const phone = typeof row?.contact_phone_number === "string" && row.contact_phone_number ? row.contact_phone_number : null;
      const credits = typeof r.credits_consumed === "number" ? r.credits_consumed : null;
      return {
        // BetterContact charges only for data it returns as valid, so an
        // undeliverable address doesn't count as found.
        found: (!!email && emailStatus !== "invalid") || !!phone,
        email,
        emailStatus,
        rawEmailStatus: rawStatus,
        phone,
        provider: typeof row?.contact_email_address_provider === "string" ? row.contact_email_address_provider : null,
        creditsConsumed: credits,
        unverifiedFields: BETTERCONTACT_UNVERIFIED,
      };
    }
    if (Date.now() > deadline) throw new BetterContactError("BetterContact didn't finish in time.");
  }
}
