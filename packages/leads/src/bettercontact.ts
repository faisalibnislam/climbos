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

// ---------------------------------------------------------------------------
// Many people in one request
// ---------------------------------------------------------------------------
// POST /async takes 1 to 100 leads; each comes back with the custom_fields it
// was sent with (as [{name, value, position}]), which is how rows are matched
// to people. A request that doesn't finish in time is left running: its id is
// returned so a later run reads it instead of paying again, and nothing is
// charged for it now. checked 2026-11-30 against
// https://doc.bettercontact.rocks/api-reference/endpoint/create.md and get.md.

/** Most leads in one request. */
export const BETTERCONTACT_BATCH = 100;
const KEY_FIELD = "climbos_key";

export type BetterContactRequest = { key: string; input: BetterContactInput; email: boolean; phone: boolean };

/** Where finished answers and running request ids are kept between runs (per workspace). */
export interface PaidLookupCache {
  get(key: string): Promise<unknown | null>;
  set(key: string, value: unknown, ttlSeconds: number): Promise<void>;
}

export type BetterContactFound = BetterContactResult & {
  /** Came from an earlier run's answer: already paid for, so it costs nothing now. */
  cached?: boolean;
};

export type BetterContactBatchOutcome = {
  results: Map<string, BetterContactFound>;
  /** People whose lookup didn't finish in time (left running, not charged). */
  timedOut: string[];
  /** Requests sent to BetterContact (0 when everything came from the cache). */
  requests: number;
};

function rowKey(row: Record<string, unknown>): string | null {
  const cf = row.custom_fields;
  if (Array.isArray(cf)) {
    for (const f of cf as Record<string, unknown>[]) if (f && f.name === KEY_FIELD && f.value !== undefined && f.value !== null) return String(f.value);
  } else if (cf && typeof cf === "object") {
    const v = (cf as Record<string, unknown>)[KEY_FIELD];
    if (v !== undefined && v !== null) return String(v);
  }
  return null;
}

function rowResult(row: Record<string, unknown>, credits: number | null): BetterContactResult {
  const email = typeof row.contact_email_address === "string" && row.contact_email_address ? row.contact_email_address.toLowerCase() : null;
  const rawStatus = typeof row.contact_email_address_status === "string" ? row.contact_email_address_status : null;
  const emailStatus = email ? mapStatus(rawStatus) : null;
  const phone = typeof row.contact_phone_number === "string" && row.contact_phone_number ? row.contact_phone_number : null;
  return {
    found: (!!email && emailStatus !== "invalid") || !!phone,
    email,
    emailStatus,
    rawEmailStatus: rawStatus,
    phone,
    provider: typeof row.contact_email_address_provider === "string" ? row.contact_email_address_provider : null,
    creditsConsumed: credits,
    unverifiedFields: BETTERCONTACT_UNVERIFIED,
  };
}

/** The cache key for one person's lookup (what was asked, not who asked). */
export function betterContactCacheKey(r: Pick<BetterContactRequest, "input" | "email" | "phone">): string {
  const n = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();
  const i = r.input;
  return `bettercontact:${r.email ? "e" : ""}${r.phone ? "p" : ""}:${n(i.firstName)}|${n(i.lastName)}|${n(i.companyDomain)}|${n(i.companyName)}|${n(i.linkedinUrl)}`;
}

/**
 * Looks many people up at once: answers already in the cache first (free),
 * then one request per group (email, phone or both; 100 people each), all
 * submitted together and polled together. Never throws for a timeout.
 */
export async function betterContactBatch(requests: BetterContactRequest[], opts: BetterContactOptions & { cache?: PaidLookupCache | null; now?: () => number }): Promise<BetterContactBatchOutcome> {
  if (!opts.apiKey) throw new BetterContactError("No BetterContact API key.");
  const doFetch = opts.fetch ?? globalThis.fetch;
  const base = (opts.baseUrl ?? DEFAULT_BASE).replace(/\/+$/, "");
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const results = new Map<string, BetterContactFound>();
  const timedOut: string[] = [];
  const usable = requests.filter((r) => r.input.firstName && r.input.lastName && (r.input.companyDomain || r.input.companyName) && (r.email || r.phone));

  // 1. Earlier answers and requests still running.
  // Each person with the key their row carries at BetterContact (a resumed request kept the earlier run's key).
  type Sent = BetterContactRequest & { sentKey: string };
  const toSend: BetterContactRequest[] = [];
  const resume = new Map<string, Sent[]>();
  for (const r of usable) {
    const hit = (await opts.cache?.get(betterContactCacheKey(r)).catch(() => null)) as { result?: BetterContactResult; pending?: string; key?: string } | null;
    if (hit?.result) results.set(r.key, { ...hit.result, unverifiedFields: BETTERCONTACT_UNVERIFIED, cached: true });
    else if (hit?.pending) resume.set(hit.pending, [...(resume.get(hit.pending) ?? []), { ...r, sentKey: hit.key ?? r.key }]);
    else toSend.push(r);
  }

  // 2. New requests, one per group of up to 100 people, all at once.
  const groups = new Map<string, BetterContactRequest[]>();
  for (const r of toSend) groups.set(`${r.email}:${r.phone}`, [...(groups.get(`${r.email}:${r.phone}`) ?? []), r]);
  const batches: BetterContactRequest[][] = [];
  for (const g of groups.values()) for (let i = 0; i < g.length; i += BETTERCONTACT_BATCH) batches.push(g.slice(i, i + BETTERCONTACT_BATCH));
  const submitted = await Promise.all(
    batches.map(async (batch) => {
      const started = await call(doFetch, `${base}/async`, opts.apiKey, {
        method: "POST",
        body: JSON.stringify({
          data: batch.map((r) => ({
            first_name: r.input.firstName,
            last_name: r.input.lastName,
            company: r.input.companyName ?? undefined,
            company_domain: r.input.companyDomain ?? undefined,
            linkedin_url: r.input.linkedinUrl ?? undefined,
            custom_fields: { [KEY_FIELD]: r.key },
          })),
          enrich_email_address: batch[0]!.email,
          enrich_phone_number: batch[0]!.phone,
        }),
      });
      const id = typeof started.id === "string" || typeof started.id === "number" ? String(started.id) : null;
      if (!id) throw new BetterContactError("BetterContact didn't return a lookup id.");
      return { id, batch: batch.map((r): Sent => ({ ...r, sentKey: r.key })) };
    }),
  );
  const running = [...submitted, ...[...resume.entries()].map(([id, batch]) => ({ id, batch }))];

  // 3. Poll every request together until each is done or time is up.
  const deadline = now() + (opts.maxWaitMs ?? 120_000);
  const open = new Map(running.map((r) => [r.id, r.batch]));
  while (open.size) {
    await sleep(opts.pollIntervalMs ?? 5_000);
    await Promise.all(
      [...open.entries()].map(async ([id, batch]) => {
        let r: Record<string, unknown> | null = null;
        try {
          r = await call(doFetch, `${base}/async/${encodeURIComponent(id)}`, opts.apiKey);
        } catch (e) {
          // An id BetterContact no longer knows (an old running request): forget it, so the next run asks afresh.
          if (e instanceof BetterContactError && /lookup id/.test(e.message)) {
            open.delete(id);
            for (const req of batch) {
              timedOut.push(req.key);
              await opts.cache?.set(betterContactCacheKey(req), {}, 60).catch(() => undefined);
            }
          }
          return;
        }
        if (String(r.status ?? "").toLowerCase() !== "terminated") return;
        open.delete(id);
        const rows = (Array.isArray(r.data) ? r.data : []) as Record<string, unknown>[];
        const credits = typeof r.credits_consumed === "number" ? r.credits_consumed : null;
        const byKey = new Map<string, Record<string, unknown>>();
        rows.forEach((row, i) => {
          const k = rowKey(row) ?? (rows.length === batch.length ? batch[i]!.sentKey : null);
          if (k) byKey.set(k, row);
        });
        for (const req of batch) {
          const row = byKey.get(req.sentKey);
          const result = row ? rowResult(row, credits) : rowResult({}, credits);
          results.set(req.key, result);
          // Kept a long time: a person's work email rarely changes, and it was paid for.
          await opts.cache?.set(betterContactCacheKey(req), { result: { ...result, unverifiedFields: undefined } }, 90 * 86_400).catch(() => undefined);
        }
      }),
    );
    if (open.size && now() > deadline) break;
  }
  for (const [id, batch] of open) {
    for (const req of batch) {
      timedOut.push(req.key);
      // Still running there: the next run reads this request instead of paying for a new one.
      await opts.cache?.set(betterContactCacheKey(req), { pending: id, key: req.sentKey }, 7 * 86_400).catch(() => undefined);
    }
  }
  return { results, timedOut, requests: submitted.length };
}
