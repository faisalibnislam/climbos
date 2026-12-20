// What the clients for Livoform, Meetrao, Influaincer and Involets share: one way to ask, and one way to fail. No packages, so it can be tested and read on its own.
export type Product = "livoform" | "meetrao" | "influaincer" | "involets";
export const PRODUCTS: Record<Product, { name: string; /** Used when an admin doesn't type another address. */ url: string; what: string }> = {
  livoform: { name: "Livoform", url: "https://livoform.com", what: "Forms" },
  meetrao: { name: "Meetrao", url: "https://meetrao.com", what: "Meetings" },
  influaincer: { name: "Influaincer", url: "https://influaincer.com", what: "Social posts" },
  involets: { name: "Involets", url: "https://www.involets.com", what: "Invoices" },
};
/** key: not accepted. plan: their plan lacks it. missing: not there. refused: understood and turned down. offline: no answer, so a change may or may not have happened. */
export type PartnerCode = "offline" | "key" | "forbidden" | "plan" | "missing" | "busy" | "refused" | "server";
export class PartnerError extends Error { constructor(public code: PartnerCode, message: string) { super(message); this.name = "PartnerError"; } }

export type Door = { url: string; key: string };
export type Json = Record<string, unknown>;
const MOST = 8_000_000;

export async function ask(product: Product, door: Door, path: string, o: { method?: "GET" | "POST" | "DELETE"; body?: object; headers?: Record<string, string> } = {}): Promise<Json> {
  const { name } = PRODUCTS[product];
  // Never follows a redirect: the key would go with it.
  const r = await fetch(`${door.url}${path}`, {
    method: o.method ?? "GET", redirect: "manual", signal: AbortSignal.timeout(25_000), body: o.body && JSON.stringify(o.body),
    headers: { authorization: `Bearer ${door.key}`, accept: "application/json", "user-agent": "climbOS", ...(o.body ? { "content-type": "application/json" } : {}), ...o.headers },
  }).catch(() => null);
  if (!r) throw new PartnerError("offline", `${name} couldn’t be reached. Try again in a minute.`);
  const raw = await r.text().catch(() => null);
  if (raw === null) throw new PartnerError("offline", `${name} stopped answering. Try again in a minute.`);
  if (raw.length > MOST) throw new PartnerError("server", `${name} sent more than climbOS can read at once.`);
  let data: unknown = null;
  try { data = raw ? JSON.parse(raw) : {}; } catch { /* not JSON */ }
  if (r.status >= 300 && r.status < 400) throw new PartnerError("refused", `${name} answers at another address. Check the address in Settings.`);
  if (r.ok) { if (!data || typeof data !== "object") throw new PartnerError("missing", `That address doesn’t answer like ${name}. Check it.`); return data as Json; }
  const e = (data as { error?: { code?: string; message?: string } } | null)?.error, said = typeof e === "object" && typeof e?.message === "string" ? ` It said: “${e.message.slice(0, 300)}”` : "";
  if (r.status === 401) throw new PartnerError("key", `${name} doesn’t accept this key any more. Make a new one there and connect again.`);
  if (e?.code === "plan_required") throw new PartnerError("plan", `The ${name} plan doesn’t include this.`);
  if (r.status === 403) throw new PartnerError("forbidden", `The ${name} key isn’t allowed to do that.${said}`);
  if (r.status === 404) throw new PartnerError("missing", `${name} can’t find that. It may have been deleted there.`);
  if (r.status === 429) throw new PartnerError("busy", `${name} is getting too many requests. Try again in a minute.`);
  if (r.status >= 500) throw new PartnerError("server", `${name} had a problem. Try again in a few minutes.`);
  throw new PartnerError("refused", `${name} didn’t accept it.${said}`);
}

export const str = (v: unknown, most = 2000): string => (typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : "").slice(0, most);
export const list = (v: unknown): Json[] => (Array.isArray(v) ? v.filter((x): x is Json => Boolean(x) && typeof x === "object") : []);
export const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
export const when = (v: unknown): number | null => { const t = typeof v === "string" && v ? Date.parse(v) : Number.NaN; return Number.isFinite(t) ? t : null; };
/** A link to show, or nothing. Never javascript: or another scheme. */
export const web = (v: unknown): string | undefined => { const s = str(v, 2000); return /^https:\/\//i.test(s) ? s : undefined; };

/** All four sign the same way: "t=<seconds>,v1=<hex HMAC-SHA256 of 't.body'>". Answers when it was signed, or null. */
export async function signedAt(secret: string, header: string, body: string, now = Date.now()): Promise<number | null> {
  const parts = Object.fromEntries(header.split(",").map((p) => p.trim().split("=", 2) as [string, string])), t = Number(parts.t), given = parts.v1 ?? "";
  if (!Number.isInteger(t) || Math.abs(now / 1000 - t) > 300) return null;
  const right = await signature(secret, t, body);
  let diff = right.length ^ given.length;
  for (let i = 0; i < right.length; i++) diff |= right.charCodeAt(i) ^ (given.charCodeAt(i) || 0);
  return diff === 0 ? t * 1000 : null;
}
export async function signature(secret: string, t: number, body: string) {
  const enc = new TextEncoder(), key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${body}`)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
