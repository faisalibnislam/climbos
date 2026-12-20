// The mail service behind campaigns: Resend, with a key of its own, apart from the one for sign-in codes. Off until both values below are set.
// https://resend.com/docs/api-reference
import { env } from "../lib";

/** CAMPAIGN_MAIL_KEY sends and manages domains. CAMPAIGN_WEBHOOK_SECRET proves what Resend tells us; without it nobody would hear of a bounce, so nothing is sent either. */
/** A stand-in on this computer, for trying it out (apps/runner/test/letters.ts). No other address counts. */
const standIn = () => { const u = process.env.CAMPAIGN_MAIL_URL ?? ""; return /^http:\/\/127\.0\.0\.1:\d+$/.test(u) ? u : null; };
export const isReady = () => (process.env.MAIL !== "off" || standIn() !== null) && Boolean(process.env.CAMPAIGN_MAIL_KEY && process.env.CAMPAIGN_WEBHOOK_SECRET);
export const NOT_READY = "Email can’t be sent yet: sending isn’t set up on climbOS’s side. You can still write and plan.";

type Json = Record<string, any>;
async function ask(path: string, method: string, body?: object, key?: string): Promise<{ status: number; body: Json; wait: number } | null> {
  const r = await fetch(`${standIn() ?? "https://api.resend.com"}${path}`, { method, headers: { authorization: `Bearer ${env("CAMPAIGN_MAIL_KEY")}`, "content-type": "application/json", ...(key ? { "idempotency-key": key } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20_000) }).catch(() => null);
  return r && { status: r.status, body: ((await r.json().catch(() => null)) as Json | null) ?? {}, wait: Number(r.headers.get("retry-after")) * 1000 || 0 };
}

export type Mail = { from: { name: string; address: string }; to: string; replyTo?: string; subject: string; html: string; text: string; /** The one-click address of RFC 8058. */ stop?: string; tag?: string };
/** sent: they have it. later: try again with the same key. failed: this address never gets it. broken: nobody would. */
export type Answer = { got: "sent"; id?: string } | { got: "later"; wait: number } | { got: "failed" } | { got: "broken"; why: string };
/** With the same key the service sends once, also when we didn't hear its answer. It remembers a key for 24 hours. */
export async function post(m: Mail, key: string): Promise<Answer> {
  const name = m.from.name.replace(/[^\p{L}\p{N} .,&'’-]/gu, "").trim().slice(0, 60);
  const r = await ask("/emails", "POST", {
    from: name ? `"${name}" <${m.from.address}>` : m.from.address, to: [m.to], subject: m.subject, html: m.html, text: m.text, ...(m.replyTo ? { reply_to: m.replyTo } : {}),
    ...(m.stop ? { headers: { "List-Unsubscribe": `<${m.stop}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } } : {}), ...(m.tag ? { tags: [{ name: "send", value: m.tag }] } : {}),
  }, key);
  const what = String(r?.body.name ?? "");
  if (r && r.status < 300) return { got: "sent", ...(typeof r.body.id === "string" ? { id: r.body.id } : {}) };
  if (what === "invalid_idempotent_request") return { got: "sent" }; // it took an earlier try, whose words were a little different
  if (what.endsWith("quota_exceeded")) return { got: "broken", why: "climbOS’s mail service reached its limit. Continue tomorrow." };
  if (!r || r.status === 408 || r.status === 409 || r.status === 429 || r.status >= 500) return { got: "later", wait: Math.min(Math.max(r?.wait ?? 0, 0), 600_000) };
  if (r.status === 401 || r.status === 403) return { got: "broken", why: "The mail service refused your sending address. Check the sending domain in Settings." };
  return { got: "failed" };
}

export type Dns = { type: string; name: string; value: string; priority: number | null; state: "found" | "waiting" | "wrong" };
export type Domain = { id: string; state: "waiting" | "verified" | "failed"; records: Dns[] };
const domainOf = (b: Json): Domain => ({
  id: String(b.id), state: b.status === "verified" ? "verified" : b.status === "failed" ? "failed" : "waiting",
  records: ((b.records ?? []) as Json[]).slice(0, 20).map((x) => ({ type: String(x.type), name: String(x.name).slice(0, 300), value: String(x.value).slice(0, 2000), priority: typeof x.priority === "number" ? x.priority : null, state: x.status === "verified" ? "found" : x.status === "failed" ? "wrong" : "waiting" })),
});
export async function makeDomain(name: string): Promise<Domain | "taken" | null> { const r = await ask("/domains", "POST", { name }); return r && r.status < 300 && r.body.id ? domainOf(r.body) : r && r.status >= 400 && r.status < 500 && r.status !== 429 && r.status !== 401 ? "taken" : null; }
/** "gone" when the service doesn't know it any more. */
export async function readDomain(id: string, verify: boolean): Promise<Domain | "gone" | null> { if (verify) await ask(`/domains/${encodeURIComponent(id)}/verify`, "POST"); const r = await ask(`/domains/${encodeURIComponent(id)}`, "GET"); return r && r.status < 300 && r.body.id ? domainOf(r.body) : r?.status === 404 ? "gone" : null; }
export async function dropDomain(id: string) { await ask(`/domains/${encodeURIComponent(id)}`, "DELETE"); }
