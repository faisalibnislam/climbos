// The one door to Gmail, Google Ads and Meta. climbOS only reads there: `ask` refuses any request that isn't on the short list in
// `READS`, before anything is sent. Google's permission for ads also allows changes, so this list is what makes it read-only.
import { v, type Infer } from "convex/values";
import { fakeFetch } from "./fake/index";
import { fail } from "./lib";
import { provider } from "./schema";

export type Provider = "gmail" | "googleAds" | "meta";
export const PROVIDERS: Provider[] = ["gmail", "googleAds", "meta"];
export const HOME: Record<Provider, "google" | "meta"> = { gmail: "google", googleAds: "google", meta: "meta" };
export const SCOPES: Record<Provider, string[]> = {
  gmail: ["openid", "email", "https://www.googleapis.com/auth/gmail.readonly"],
  googleAds: ["openid", "email", "https://www.googleapis.com/auth/adwords"],
  meta: ["ads_read"],
};
/** Asked for only when the admin ticks "Page posts too". */
export const META_POSTS = ["pages_show_list", "pages_read_engagement", "read_insights"];
/** The scope a connection is useless without. */
export const NEEDS: Record<Provider, string> = { gmail: SCOPES.gmail[2]!, googleAds: SCOPES.googleAds[2]!, meta: "ads_read" };
export const ADS_VERSION = "v26", GRAPH = "v27.0";
export const MOST_PER_PROVIDER = 3;
/** Where each provider's requests start. No other file spells out a provider's address. */
export const AT = { token: "https://oauth2.googleapis.com/token", revoke: "https://oauth2.googleapis.com/revoke", meta: `https://graph.facebook.com/${GRAPH}` };

const SEARCH = /^\/v26\/customers\/\d+\/googleAds:search$/, OAUTH = "oauth2.googleapis.com", META = "graph.facebook.com";
/** Every request climbOS may make to a provider. The two POSTs to Google's sign-in end or renew climbOS's own access, and so does Meta's DELETE. */
export const READS: { host: string; method: "GET" | "POST" | "DELETE"; path: RegExp }[] = [
  { host: OAUTH, method: "POST", path: /^\/token$/ },
  { host: OAUTH, method: "POST", path: /^\/revoke$/ },
  { host: "gmail.googleapis.com", method: "GET", path: /^\/gmail\/v1\/users\/me\/(profile|messages|threads|drafts)(\/[\w-]+)?$/ },
  { host: "googleads.googleapis.com", method: "GET", path: /^\/v26\/customers:listAccessibleCustomers$/ },
  { host: "googleads.googleapis.com", method: "POST", path: SEARCH },
  // The person, an ad account or a numbered thing. Of Meta's other paths only the token exchange: `oauth/revoke` and `logout` act over GET.
  { host: META, method: "GET", path: /^\/v27\.0\/(oauth\/access_token|(me|act_\d+|\d+(_\d+)?)(\/\w+)?)$/ },
  { host: META, method: "DELETE", path: /^\/v27\.0\/me\/permissions$/ },
];

/** A name in a query that would make a server treat a read as something else, or that puts a token where addresses are written down. */
function sly(key: string) {
  const k = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  return k.includes("method") || k.includes("override") || ["batch", "accesstoken", "oauthtoken", "bearertoken"].includes(k);
}
/** What an account paid or may pay. climbOS never asks. */
const COST = /cost|spen[dt]|budget|bid|amount|roas|(?<![a-z])cp[acemvp](?![a-z])/i;
/** Meta's usual numbers include what was spent, so its insights are only read by name. */
const UNNAMED = /(?:^|[,{])\s*insights(?!(?:\.\w+\([^)]*\))*\{)/i;
/** Something shaped like a provider's token or secret, wherever it stands. */
const GOOGLES = /ya29\.\w|1\/\/[\w-]{20,}|GOCSPX-/, METAS = /EAA[A-Za-z0-9]{20,}/, PRETEND = /fake-(?:access|refresh|meta)-/;
/** Meta's address without its places in a list: their letters can hold "EAA" by chance. One that starts like a token stays, and is refused. */
function withoutPlaces(u: URL): string {
  const rest = new URL(u);
  for (const k of ["after", "before"]) if (!u.searchParams.getAll(k).some((x) => /(?<![A-Za-z0-9])EAA/.test(plain(x)))) rest.searchParams.delete(k);
  return rest.href;
}
/** An address as a server might come to read it: decoded, however often it was encoded. */
function plain(url: string): string {
  for (let n = 0, was = ""; n < 5 && was !== url; n++) { was = url; try { url = decodeURIComponent(url); } catch { /* a lone % */ } }
  return url;
}
const SEARCH_KEYS = ["query", "pageToken", "searchSettings"];
/** One SELECT and nothing else. What stands in quotes is a value, such as a campaign's name. */
function onlySelects(body: string | undefined): boolean {
  let b: unknown;
  try { b = JSON.parse(body ?? ""); } catch { return false; }
  if (!b || typeof b !== "object" || Array.isArray(b) || !Object.keys(b).every((k) => SEARCH_KEYS.includes(k))) return false;
  // Written back the same, so no name is there twice for another reader to take the other one.
  if (JSON.stringify(b) !== body) return false;
  const { query } = b as { query?: unknown };
  if (typeof query !== "string" || !query.startsWith("SELECT ") || query.includes(";")) return false;
  const bare = query.slice(7).replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g, " ");
  return !/['"]/.test(bare) && !COST.test(bare) && !/\b(select|insert|update|delete|mutate|create|remove|set|drop|alter|into|merge|replace)\b/i.test(bare);
}

/** Whether this exact request is one climbOS may make. */
export const allowed = (method: string, url: string, body?: string): boolean => {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== "https:" || u.port || u.username || u.password || url.includes("#")) return false;
  // As it was written, too: no dots, line breaks, backslashes, empty user info or spelled-out port that were tidied away.
  if (url.split("?", 1)[0] !== `https://${u.host}${u.pathname}`) return false;
  if (!READS.some((r) => r.host === u.host && r.method === method && r.path.test(u.pathname))) return false;
  if (method !== "POST" && body !== undefined) return false;
  // A POST says everything in its body.
  if (method === "POST" && u.search) return false;
  if (u.host === OAUTH) return !METAS.test(plain(body ?? ""));
  if (u.search.includes(";") || [...u.searchParams.keys()].some(sly)) return false;
  // Meta's token exchange carries a token and climbOS's secret in its address. No other address may.
  const at = plain(u.href), trade = u.host === META && u.pathname.endsWith("/oauth/access_token");
  if (GOOGLES.test(at) || (!trade && (METAS.test(u.host === META ? plain(withoutPlaces(u)) : at) || PRETEND.test(at) || ["fb_exchange_token", "client_secret", "code"].some((k) => u.searchParams.has(k))))) return false;
  if (u.host === META && !trade) {
    // Its fields can carry their own instructions. A page's cursor is only letters by chance.
    const asked = [...u.searchParams].filter(([k]) => k !== "after" && k !== "before").map(([, x]) => x);
    if (asked.some((x) => /\bmethod\s*[(=]/i.test(x) || COST.test(x) || UNNAMED.test(x))) return false;
    if (u.pathname.endsWith("/insights") && !u.searchParams.get("fields") && !u.searchParams.get("metric")) return false;
  }
  return SEARCH.test(u.pathname) ? onlySelects(body) : true;
};

export type Asked = { status: number; json: unknown; headers: Headers };
export type Asker = (url: string, init?: { method?: "GET" | "POST" | "DELETE"; token?: string; body?: string | URLSearchParams; headers?: Record<string, string> }) => Promise<Asked>;

const refuse = () => fail("read_only", "climbOS only reads from connected accounts.");
const offline = (host: string) => fail("offline", `${host === META ? "Meta" : "Google"} couldn’t be reached. Try again in a minute.`);
/** Whether an address holds the token, as it is or encoded. */
const holds = (url: string, token: string) => url.includes(token) || plain(url).includes(token) || [...new URL(url).searchParams].flat().some((x) => x.includes(token));
/** Whether a token belongs at the other provider. */
const astray = (host: string, token: string) => (host === META ? /^(?:ya29\.|1\/\/|GOCSPX-)/ : /^EAA/).test(token);
/** Pretend accounts take only pretend tokens and codes, so ending a real connection can never look done. */
function pretend(url: string, method: string, body: string | undefined, token: string | undefined): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return true; } // refused as an address
  const form = new URLSearchParams(u.host === OAUTH ? body : ""), given = [token, ...["token", "refresh_token", "code"].flatMap((k) => form.getAll(k)), ...["code", "fb_exchange_token"].flatMap((k) => u.searchParams.getAll(k))].filter((x) => x !== undefined);
  const ends = u.host === OAUTH && u.pathname === "/revoke" || method === "DELETE";
  return given.every((x) => x.startsWith("fake-")) && (!ends || given.length > 0);
}

/** Asks a provider. Refuses anything but a read before it is sent. An answer that isn't fine comes back with its status: read that and `codeOf(json)`, never the provider's own words. */
export const ask: Asker = async (url, init = {}) => {
  const method = init.method ?? "GET", body = init.body === undefined ? undefined : String(init.body), { token } = init, fake = fakeOn();
  if (fake && !pretend(url, method, body, token)) fail("pretend", "Pretend accounts are on here, so a real account can’t be used.");
  if (!allowed(method, url, body)) refuse();
  // The manager account a Google Ads account is reached through is the only header a caller may add.
  for (const [name, value] of Object.entries(init.headers ?? {})) if (name.toLowerCase() !== "login-customer-id" || !/^\d{1,20}$/.test(value)) refuse();
  if (token !== undefined && (!/^[\x21-\x7e]+$/.test(token) || holds(url, token))) refuse();
  const { href, host } = new URL(url);
  if (token !== undefined && astray(host, token)) refuse();
  const send: RequestInit = {
    method, body, redirect: "error", signal: AbortSignal.timeout(15_000),
    headers: {
      accept: "application/json", ...init.headers, ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      ...(body === undefined ? {} : { "content-type": host === OAUTH ? "application/x-www-form-urlencoded" : "application/json" }),
    },
  };
  // What went wrong on the way can name the address, so none of it is kept.
  const r = await (async () => (fake ? fakeFetch(href, send) : await fetch(href, send)))().catch(() => null);
  if (!r || r.redirected || (r.status >= 300 && r.status < 400)) return offline(host);
  const text = await r.text().catch(() => null);
  if (text === null) return offline(host);
  let json: unknown = null;
  try { json = JSON.parse(text); } catch { /* not JSON: the status says enough */ }
  if (!r.ok) console.error("provider", host, r.status, codeOf(json));
  return { status: r.status, json, headers: r.headers };
};

/** The app's keys at Google or Meta, or null until both are in the cloud's settings. */
export const keysOf = (home: "google" | "meta"): { id: string; secret: string } | null => {
  const [id, secret] = home === "google" ? [process.env.CONNECT_GOOGLE_ID, process.env.CONNECT_GOOGLE_SECRET] : [process.env.CONNECT_META_ID, process.env.CONNECT_META_SECRET];
  return id && secret ? { id, secret } : null;
};
/** The address climbOS is served from. Missing means the live site, as elsewhere. */
export const site = () => (process.env.SITE_URL ?? "https://climbos.app").replace(/\/+$/, "");
/** Pretend accounts, for building and previews. Never on the live site, whatever the setting says. */
export const fakeOn = (): boolean => {
  if (process.env.CONNECT_FAKE !== "1") return false;
  if (!/^https?:\/\/(www\.)?climbos\.app$/i.test(site())) return true;
  console.error("CONNECT_FAKE is ignored on the live site");
  return false;
};

type Bag = Record<string, unknown>;
const bag = (x: unknown): Bag => (x && typeof x === "object" ? (x as Bag) : {});
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
/** The provider's error code, or "" when it isn't a plain one. Google Ads puts its own deeper down than Google's usual status. */
export const codeOf = (json: unknown): string => {
  const { error } = bag(json), e = bag(error);
  const deep = list(e.details).flatMap((d) => list(bag(d).errors)).flatMap((x) => Object.values(bag(bag(x).errorCode)))[0];
  const code = typeof error === "string" ? error : deep ?? e.status ?? e.code, text = typeof code === "string" || typeof code === "number" ? String(code) : "";
  return /^[\w.]{1,60}$/.test(text) && !/^(ya29\.|EAA|GOCSPX)/.test(text) ? text : "";
};

/** Google Ads may give these as a 401, though they are about the account and not the token: the login has no Google Ads, no account has that number, or the person or their organization has something to switch on first. */
const NOT_THE_TOKEN = ["NOT_ADS_USER", "CUSTOMER_NOT_FOUND", "TWO_STEP_VERIFICATION_NOT_ENROLLED", "ORGANIZATION_NOT_APPROVED"];
/** Whether a provider refused the token itself, which ends the connection. */
export const tokenRefused = (provider: Provider, status: number, code: string): boolean => (status === 401 && !NOT_THE_TOKEN.includes(code)) || (provider === "meta" && code === "190");

const META_BUSY = new Set(["4", "17", "32", "613", ...Array.from({ length: 15 }, (_, n) => String(80_000 + n))]);
/** What went wrong, for the person. */
export const sentence = (provider: Provider, status: number, code: string): string => {
  const meta = provider === "meta";
  if (code === "CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION") return "Google hasn’t approved climbOS to read real Google Ads accounts yet. climbOS staff can apply for it.";
  if (code === "NOT_ADS_USER") return "That Google account has no Google Ads. Connect the Google account you open Google Ads with.";
  if (code === "TWO_STEP_VERIFICATION_NOT_ENROLLED") return "Google Ads opens only for accounts with 2-Step Verification. Turn it on for that Google account, then try again.";
  if (code === "ORGANIZATION_NOT_APPROVED") return "The organization behind that Google account hasn’t allowed climbOS. Ask its Google admin to allow it, then try again.";
  // Meta says a token has ended with its code 190, often with status 400.
  if (status === 401 || code === "invalid_grant" || (meta && code === "190")) return "This account’s connection has ended. An owner or admin can connect it again in Settings.";
  if (status === 429 || (meta && META_BUSY.has(code))) return "That account has answered too many requests for now. Try again in a few minutes.";
  return `${meta ? "Meta" : "Google"} couldn’t be read just now. Try again in a minute.`;
};

/** Where an import came from. */
export const origin = v.object({ provider, connection: v.string(), account: v.string(), via: v.optional(v.string()), item: v.string() });
/** What an import gives New test: only what a person could have typed or uploaded. Same shape as `Taken` in the web app's lib/connect.ts. */
export const taken = v.object({
  title: v.optional(v.string()), text: v.optional(v.string()), fields: v.record(v.string(), v.string()),
  files: v.array(v.object({ id: v.string(), name: v.string(), mime: v.string(), size: v.number() })), pictures: v.array(v.string()), notes: v.array(v.string()), origin,
});
export type Taken = Infer<typeof taken>;
/** A real number offered as a result, saved only when the person adds it. `value` is null when there are too few to give a rate. */
export const proposal = v.object({ measure: v.union(v.literal("clickRate"), v.literal("conversionRate"), v.literal("engagementRate"), v.literal("replyRate")), value: v.union(v.number(), v.null()), counts: v.string() });
export type Proposal = Infer<typeof proposal>;
export const fetched = v.object({ from: v.string(), to: v.string(), proposals: v.array(proposal), notes: v.array(v.string()) });
export type Fetched = Infer<typeof fetched>;
