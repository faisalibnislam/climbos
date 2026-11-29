// Client for a self-hosted Reacher backend (check-if-email-exists,
// https://github.com/reacherhq/check-if-email-exists, MIT licence; climbOS only
// calls it over HTTP). Reacher talks SMTP to the company's mail server to
// see if a mailbox exists, so it has to run on a machine that may open
// outbound connections on port 25 with a clean IP (the worker's Fly.io
// network, not Vercel). Self-hosted means no per-check cost.
//
// API: POST {baseUrl}/v1/check_email with { to_email, from_email?, hello_name? }.
// /v1 takes the same input and output as the sunset /v0 but respects the
// server's throttle (429 when over it). With RCH__HEADER_SECRET set on the
// backend, every request must carry it in the x-reacher-secret header; a
// missing or wrong secret is rejected with 400. from_email and hello_name are
// ignored by the backend unless a proxy is set, so the SMTP sender comes from
// RCH__FROM_EMAIL / RCH__HELLO_NAME on the Reacher server.
// checked 2026-11-29 against https://github.com/reacherhq/check-if-email-exists/blob/master/backend/openapi.json
// and backend/src/http/{mod.rs,v0/check_email/post.rs,v1/check_email/post.rs}

export type ReacherOptions = {
  baseUrl: string;
  fetch?: typeof fetch;
  /** The backend's header secret, if it has one. Never logged. */
  secret?: string;
  /** Sender used in the SMTP conversation (MAIL FROM). Reacher only honours it with a proxy. */
  fromEmail?: string;
  /** Name used in the SMTP HELO/EHLO. Reacher only honours it with a proxy. */
  helloName?: string;
  timeoutMs?: number;
};

export type ReacherVerdict = {
  email: string;
  /** Reacher's own verdict: safe, risky, invalid or unknown. */
  reachable: "safe" | "risky" | "invalid" | "unknown";
  /** In climbOS words (contacts.email_status, with unknown meaning unverified). */
  status: "valid" | "risky" | "invalid" | "unknown";
  catchAll: boolean | null;
  disposable: boolean | null;
  role: boolean | null;
  deliverable: boolean | null;
  mxAcceptsMail: boolean | null;
};

export class ReacherError extends Error {
  override name = "ReacherError";
}

const bool = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);

export async function reacherVerify(email: string, opts: ReacherOptions): Promise<ReacherVerdict> {
  const base = opts.baseUrl.replace(/\/+$/, "");
  if (!/^https?:\/\//.test(base)) throw new ReacherError("Reacher's address must start with http:// or https://.");
  const doFetch = opts.fetch ?? globalThis.fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 60_000);
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json" };
  if (opts.secret) headers["x-reacher-secret"] = opts.secret;
  const body: Record<string, string> = { to_email: email.trim() };
  if (opts.fromEmail) body.from_email = opts.fromEmail;
  if (opts.helloName) body.hello_name = opts.helloName;
  let res: Response;
  try {
    res = await doFetch(`${base}/v1/check_email`, { method: "POST", headers, body: JSON.stringify(body), signal: controller.signal });
  } catch (e) {
    throw new ReacherError(controller.signal.aborted ? "Reacher took too long to answer." : `Couldn't reach Reacher: ${(e as Error).message}`);
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 401 || res.status === 403) throw new ReacherError("Reacher refused the request; check REACHER_SECRET.");
  if (res.status === 400) {
    // warp answers 400 'Missing/Invalid request header "x-reacher-secret"' for a bad secret.
    const text = await res.text().catch(() => "");
    if (/x-reacher-secret/i.test(text)) throw new ReacherError("Reacher refused the request; check REACHER_SECRET.");
    throw new ReacherError("Reacher answered 400.");
  }
  if (res.status === 429) throw new ReacherError("Reacher is over its throttle; try again later.");
  if (!res.ok) throw new ReacherError(`Reacher answered ${res.status}.`);
  let json: Record<string, unknown>;
  try {
    json = (await res.json()) as Record<string, unknown>;
  } catch {
    throw new ReacherError("Reacher's answer wasn't JSON.");
  }
  const reachable = String(json.is_reachable ?? "unknown") as ReacherVerdict["reachable"];
  const misc = (json.misc ?? {}) as Record<string, unknown>;
  const mx = (json.mx ?? {}) as Record<string, unknown>;
  const smtp = (json.smtp ?? {}) as Record<string, unknown>;
  const status: ReacherVerdict["status"] =
    reachable === "safe" ? "valid" : reachable === "risky" ? "risky" : reachable === "invalid" ? "invalid" : "unknown";
  return {
    email: typeof json.input === "string" ? json.input : email.trim(),
    reachable: ["safe", "risky", "invalid", "unknown"].includes(reachable) ? reachable : "unknown",
    status,
    catchAll: bool(smtp.is_catch_all),
    disposable: bool(misc.is_disposable),
    role: bool(misc.is_role_account),
    deliverable: bool(smtp.is_deliverable),
    mxAcceptsMail: bool(mx.accepts_mail),
  };
}
