// A workspace's own sending domain: checking what was typed, the DNS records
// people will need, and Resend's domains API. Resend is called only when
// RESEND_API_KEY is set; without it the page explains the records instead.

export type DomainStatus = "not_started" | "pending" | "verified" | "failed" | "temporary_failure";
export type DnsRecord = { record: string; name: string; type: string; value: string; priority?: number; status?: string };

const STATUSES: ReadonlySet<string> = new Set(["not_started", "pending", "verified", "failed", "temporary_failure"]);
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** Lowercase bare domain from what was typed (an address, URL or domain), or null. */
export function normaliseDomain(raw: string): string | null {
  let d = raw.trim().toLowerCase();
  if (d.includes("@")) d = d.split("@").pop() ?? "";
  d = d.replace(/^[a-z]+:\/\//, "").split(/[/?#:]/)[0]!.replace(/\.$/, "");
  if (d.length < 4 || d.length > 253) return null;
  const labels = d.split(".");
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l))) return null;
  if (!/^[a-z]{2,63}$/.test(labels.at(-1)!)) return null;
  return d;
}

/** The part before the @, lowercased, or null if it isn't a plain mailbox name. */
export function normaliseLocalPart(raw: string): string | null {
  const l = raw.trim().toLowerCase();
  return /^[a-z0-9]([a-z0-9._+-]{0,62}[a-z0-9])?$/.test(l) ? l : null;
}

/**
 * A domain's status in climbOS words. Resend's domain statuses are
 * not_started, pending, verified, failed, partially_verified and
 * partially_failed (temporary_failure is a per-record status). Partial
 * results mean some records still need fixing, so they read as pending or
 * failed. checked 2026-11-29 against https://github.com/resend/resend-openapi
 * (resend.yaml: Domain.status, DomainRecord.status)
 */
export function toStatus(s: unknown): DomainStatus {
  if (s === "partially_verified") return "pending";
  if (s === "partially_failed") return "failed";
  return typeof s === "string" && STATUSES.has(s) ? (s as DomainStatus) : "pending";
}

/**
 * What Resend usually asks for, shown before a domain is created with Resend:
 * the Return-Path subdomain defaults to "send" (custom_return_path), and the
 * MX host names the sending region. The DKIM value is unique per domain, so
 * it's described, not invented.
 */
export function expectedRecords(domain: string): DnsRecord[] {
  return [
    { record: "SPF", type: "MX", name: `send.${domain}`, value: "feedback-smtp.<region>.amazonses.com", priority: 10 },
    { record: "SPF", type: "TXT", name: `send.${domain}`, value: "v=spf1 include:amazonses.com ~all" },
    { record: "DKIM", type: "TXT", name: `resend._domainkey.${domain}`, value: "p=… (a public key Resend gives you)" },
    { record: "DMARC", type: "TXT", name: `_dmarc.${domain}`, value: "v=DMARC1; p=none;" },
  ];
}

function records(raw: unknown): DnsRecord[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 20).flatMap((r) => {
    const o = r as Record<string, unknown>;
    if (!o || typeof o.name !== "string" || typeof o.value !== "string") return [];
    return [
      {
        record: String(o.record ?? ""), // SPF, DKIM, Receiving, Tracking or TrackingCAA
        name: o.name,
        type: String(o.type ?? ""),
        value: o.value,
        ...(typeof o.priority === "number" ? { priority: o.priority } : {}),
        ...(typeof o.status === "string" ? { status: o.status } : {}),
      },
    ];
  });
}

export type ResendDomain = { id: string; status: DomainStatus; records: DnsRecord[] };

/**
 * Resend's domains API: POST /domains { name } -> 201 { id, status, records },
 * GET /domains/{id}, POST /domains/{id}/verify, DELETE /domains/{id}. Errors
 * are { statusCode, name, message }.
 * checked 2026-11-29 against https://github.com/resend/resend-openapi (resend.yaml)
 * and https://resend.com/docs/api-reference/errors
 */
export function resendDomains(apiKey: string, fetcher: typeof fetch = fetch) {
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetcher(`https://api.resend.com${path}`, {
      method,
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new Error(typeof json.message === "string" ? json.message : `Resend request failed (${res.status}).`);
    return json;
  };
  const domain = (j: Record<string, unknown>): ResendDomain => ({ id: String(j.id ?? ""), status: toStatus(j.status), records: records(j.records) });
  return {
    create: async (name: string) => domain(await call("POST", "/domains", { name })),
    get: async (id: string) => domain(await call("GET", `/domains/${encodeURIComponent(id)}`)),
    verify: async (id: string) => void (await call("POST", `/domains/${encodeURIComponent(id)}/verify`)),
    remove: async (id: string) => void (await call("DELETE", `/domains/${encodeURIComponent(id)}`)),
  };
}
