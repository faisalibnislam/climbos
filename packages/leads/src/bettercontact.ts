// Client for BetterContact (https://bettercontact.rocks), a paid waterfall
// that checks many email and phone sources for one person. Only called when
// the free steps found nothing verified, the workspace allows paid lookups
// and its monthly cap has room. Each call costs credits.
//
// NOT CHECKED AGAINST THE LIVE API. Written from memory of BetterContact's
// docs; confirm every item in BETTERCONTACT_UNVERIFIED before switching
// paid lookups on:
export const BETTERCONTACT_UNVERIFIED = [
  "base URL https://app.bettercontact.rocks/api/v2",
  "POST /async starts a lookup and answers { success, id }",
  "GET /async/{id} answers { status: 'terminated' | 'in progress', credits_consumed, data: [...] }",
  "auth header X-API-Key",
  "request fields first_name, last_name, company, company_domain, linkedin_url, enrich_email_address, enrich_phone_number",
  "result fields contact_email_address, contact_email_address_status, contact_phone_number, email_provider, enriched",
  "email statuses deliverable, catch_all_safe, catch_all_not_safe, undeliverable",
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
  provider: string | null;
  /** As BetterContact reports it; null if it didn't say. */
  creditsConsumed: number | null;
  /** Response fields this client relies on that nobody has checked against the live API yet. */
  unverifiedFields: readonly string[];
};

export class BetterContactError extends Error {
  override name = "BetterContactError";
}

const DEFAULT_BASE = "https://app.bettercontact.rocks/api/v2";

function mapStatus(raw: string | null): BetterContactResult["emailStatus"] {
  if (!raw) return null;
  const s = raw.toLowerCase();
  if (s === "deliverable") return "valid";
  if (s === "catch_all_safe" || s === "catch_all_not_safe" || s.includes("catch")) return "risky";
  if (s === "undeliverable" || s === "invalid") return "invalid";
  return "risky";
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
  if (res.status === 401 || res.status === 403) throw new BetterContactError("BetterContact refused the API key.");
  if (res.status === 402) throw new BetterContactError("The BetterContact account is out of credits.");
  if (!res.ok) throw new BetterContactError(`BetterContact answered ${res.status}.`);
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    throw new BetterContactError("BetterContact's answer wasn't JSON.");
  }
}

export async function betterContactEnrich(input: BetterContactInput, opts: BetterContactOptions): Promise<BetterContactResult> {
  if (!opts.apiKey) throw new BetterContactError("No BetterContact API key.");
  if (!input.firstName || !input.lastName || !(input.companyDomain || input.companyName || input.linkedinUrl)) {
    throw new BetterContactError("A lookup needs a first and last name plus the company or a LinkedIn profile.");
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
    if (status === "terminated" || status === "done" || status === "completed") {
      const row = (Array.isArray(r.data) ? r.data[0] : null) as Record<string, unknown> | null;
      const email = typeof row?.contact_email_address === "string" && row.contact_email_address ? row.contact_email_address.toLowerCase() : null;
      const rawStatus = typeof row?.contact_email_address_status === "string" ? row.contact_email_address_status : null;
      const credits = typeof r.credits_consumed === "number" ? r.credits_consumed : null;
      return {
        found: !!email || !!row?.contact_phone_number,
        email,
        emailStatus: email ? mapStatus(rawStatus) : null,
        rawEmailStatus: rawStatus,
        phone: typeof row?.contact_phone_number === "string" && row.contact_phone_number ? row.contact_phone_number : null,
        provider: typeof row?.email_provider === "string" ? row.email_provider : null,
        creditsConsumed: credits,
        unverifiedFields: BETTERCONTACT_UNVERIFIED,
      };
    }
    if (Date.now() > deadline) throw new BetterContactError("BetterContact didn't finish in time.");
  }
}
