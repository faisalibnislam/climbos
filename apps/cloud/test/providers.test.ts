// The door to Gmail, Google Ads and Meta: only reads leave, a token never shows, and only the right person gets one.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import type { ActionCtx } from "../convex/_generated/server";
import type { Role } from "../convex/access";
import { withToken } from "../convex/connections";
import { b64url, HOUR, seal, sha256 } from "../convex/lib";
import { META_POSTS, allowed, ask, codeOf, fakeOn, keysOf, READS, SCOPES, sentence, type Provider } from "../convex/providers";
import schema from "../convex/schema";
import { createTeam } from "../convex/teams";
import { web } from "../table";
import { seedConnection } from "./seed-connection";

const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me", ADS = "https://googleads.googleapis.com/v26", GRAPH = "https://graph.facebook.com/v27.0", OAUTH = "https://oauth2.googleapis.com";
const SECRET = "ya29.secret-token_1", METAS = "EAABsecrettoken1";
type Method = "GET" | "POST" | "DELETE";
const fetched = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
let said: string[];
const problem = async (p: Promise<unknown>) => p.then(() => ({ code: "ok", message: "" }), (e) => (typeof e.data === "string" ? JSON.parse(e.data) : e.data ?? { code: String(e), message: "" }) as { code: string; message: string });
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  said = [];
  fetched.mockReset().mockImplementation(async () => reply({ fine: true }));
  vi.stubGlobal("fetch", fetched);
  for (const m of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, m).mockImplementation((...a) => { said.push(a.map(String).join(" ")); });
  delete process.env.CONNECT_FAKE;
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); delete process.env.CONNECT_FAKE; });

const search = (query: string) => JSON.stringify({ query });
const WRITES: [Method, string, string?][] = [
  ["POST", `${GMAIL}/messages/send`], ["POST", `${GMAIL}/drafts`], ["POST", `${GMAIL}/messages/abc/modify`], ["POST", `${GMAIL}/messages/abc/trash`], ["DELETE", `${GMAIL}/messages/abc`],
  ["GET", "https://gmail.googleapis.com/gmail/v1/users/someone@else.test/messages"],
  ["POST", `${ADS}/customers/1/googleAds:mutate`], ["POST", `${ADS}/customers/1/campaigns:mutate`], ["POST", `${ADS}/customers/1/googleAds:search`, search("UPDATE x")],
  ["POST", `${GRAPH}/act_1/ads`], ["POST", `${GRAPH}/123/feed`], ["DELETE", `${GRAPH}/123`],
  ["GET", "http://graph.facebook.com/v27.0/me"], ["GET", "https://graph.facebook.com.evil.test/v27.0/me"], ["GET", "https://graph.facebook.com:8443/v27.0/me"],
];
/** Ways around the list: each was tried against it. */
const TRICKS: [string, Method, string, string?][] = [
  // A path that isn't what it looks like.
  ["dots up to another mailbox", "GET", `${GMAIL}/../someone@else.test/messages`],
  ["dots inside the path", "GET", `${GMAIL}/messages/../../me/settings`],
  ["dots that come back to an allowed path", "GET", `${GMAIL}/settings/../messages`],
  ["encoded dots", "GET", `${GMAIL}/labels/%2e%2e/messages`],
  ["an encoded slash", "GET", `${GRAPH}/me%2Fpermissions`],
  ["an encoded slash after an allowed path", "GET", `${GMAIL}/messages%2Fsend`],
  ["a doubly encoded slash", "GET", `${GRAPH}/me%252Fads`],
  ["a double slash", "GET", `${GRAPH}//me`],
  ["a slash at the end", "POST", `${OAUTH}/token/`],
  ["a backslash", "GET", "https://graph.facebook.com\\v27.0\\me"],
  ["a line break", "GET", `${GRAPH}/me\n/ads`],
  ["a path parameter", "GET", `${GRAPH}/me;method=delete`],
  ["another version", "GET", "https://graph.facebook.com/v26.0/me"],
  ["no version", "GET", "https://graph.facebook.com/me"],
  ["Gmail's upload door", "POST", "https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send"],
  ["Google's batch door", "POST", "https://gmail.googleapis.com/batch/gmail/v1"],
  ["an attachment", "GET", `${GMAIL}/messages/abc/attachments/def`],
  ["Meta ending a token over GET", "GET", `${GRAPH}/oauth/revoke?revoke_token=x`],
  ["Meta's sign-out", "GET", `${GRAPH}/logout`],
  ["a word where Meta has an id", "GET", `${GRAPH}/search?q=x`],
  ["the same in capitals", "GET", `${GRAPH}/OAuth/revoke?revoke_token=x`],
  ["a customer that isn't a number", "POST", `${ADS}/customers/1%2F..%2F2/googleAds:search`, search("SELECT a FROM b")],
  ["a streamed search", "POST", `${ADS}/customers/1/googleAds:searchStream`, search("SELECT a FROM b")],
  // Another host.
  ["a host after the user info", "GET", "https://graph.facebook.com@evil.test/v27.0/me"],
  ["user info before the host", "GET", "https://me:pw@graph.facebook.com/v27.0/me"],
  ["empty user info", "GET", "https://@graph.facebook.com/v27.0/me"],
  ["a dot after the host", "GET", "https://graph.facebook.com./v27.0/me"],
  ["the usual port, spelled out", "GET", "https://graph.facebook.com:443/v27.0/me"],
  ["one provider's path at another", "GET", "https://gmail.googleapis.com/v27.0/me"],
  ["no scheme", "GET", "//graph.facebook.com/v27.0/me"],
  ["not an address", "GET", "me"],
  // A read that asks to be treated as a write.
  ["a method in the query", "GET", `${GRAPH}/act_1/ads?method=post`],
  ["a method in capitals", "GET", `${GRAPH}/123?METHOD=delete`],
  ["an encoded method", "GET", `${GRAPH}/123?%6dethod=delete`],
  ["a method as a list", "GET", `${GRAPH}/123?method[]=delete`],
  ["a second method", "GET", `${GRAPH}/123?fields=name&method=delete`],
  ["a method after a semicolon", "GET", `${GRAPH}/123?fields=name;method=delete`],
  ["a method inside the fields", "GET", `${GRAPH}/me?fields=photos.method(delete)`],
  ["a method folded into another value", "GET", `${GRAPH}/123?fields=name%26method=delete`],
  ["a query on a search's address", "POST", `${ADS}/customers/1/googleAds:search?query=UPDATE`, search("SELECT a FROM b")],
  ["_method", "GET", `${GMAIL}/messages/abc?_method=DELETE`],
  ["X-HTTP-Method-Override in the query", "GET", `${GMAIL}/messages/abc?X-HTTP-Method-Override=DELETE`],
  ["$httpMethod", "GET", `${GMAIL}/messages/abc?$httpMethod=DELETE`],
  ["a method on the one delete", "DELETE", `${GRAPH}/me/permissions?method=post`],
  ["a batch in the query", "GET", `${GRAPH}/me?batch=[]`],
  ["a body on a read", "GET", `${GRAPH}/me`, "method=delete"],
  ["a body on the one delete", "DELETE", `${GRAPH}/me/permissions`, "method=post"],
  // A token where addresses are written down.
  ["a token in the address", "GET", `${GRAPH}/me?access_token=x`],
  ["Google's name for it", "GET", `${GMAIL}/profile?oauth_token=x`],
  ["a token to revoke in the address", "POST", `${OAUTH}/revoke?token=x`],
  ["something shaped like Google's token", "GET", `${GMAIL}/profile?x=ya29.abc`],
  ["the same, encoded twice", "GET", `${GMAIL}/profile?x=%2579a29%252Eabc`],
  ["a refresh token", "GET", `${GMAIL}/messages?q=1//0gabcdefghijklmnopqrstu`],
  ["something shaped like Meta's token", "GET", `${GRAPH}/me?x=EAABsbCS1iHgBAKZCqZCZA1234567`],
  ["Google's client secret", "GET", `${GRAPH}/me?x=GOCSPX-abc`],
  ["a pretend token", "GET", `${GRAPH}/me?x=fake-meta-long`],
  ["the app's secret outside the token exchange", "GET", `${GRAPH}/me?client_secret=s`],
  ["a code outside the token exchange", "GET", `${GRAPH}/me?code=c`],
  ["a token to exchange outside the exchange", "GET", `${GRAPH}/me?fb_exchange_token=t`],
  ["Google's token in Meta's exchange", "GET", `${GRAPH}/oauth/access_token?grant_type=fb_exchange_token&fb_exchange_token=ya29.abc`],
  ["Meta's token in Google's revoke", "POST", `${OAUTH}/revoke`, "token=EAABsbCS1iHgBAKZCqZCZA1234567"],
  // What an account cost, which climbOS never asks for.
  ...["metrics.cost_micros", "metrics.average_cost", "metrics.average_cpc", "metrics.average_cpm", "metrics.cost_per_conversion", "campaign_budget.amount_micros", "ad_group.cpc_bid_micros"].map((f): [string, Method, string, string] => [f, "POST", `${ADS}/customers/1/googleAds:search`, search(`SELECT campaign.id, ${f} FROM campaign`)]),
  ...["spend", "cpc", "cpm", "cpp", "cost_per_unique_click", "cost_per_action_type", "social_spend"].map((f): [string, Method, string] => [`Meta's ${f}`, "GET", `${GRAPH}/123/insights?fields=impressions,${f}`]),
  ["spend inside other fields", "GET", `${GRAPH}/act_1/ads?fields=name,insights{impressions,spend}`],
  ["a budget", "GET", `${GRAPH}/act_1/campaigns?fields=daily_budget`],
  ["Meta's usual numbers, which include spend", "GET", `${GRAPH}/123/insights`],
  ["the same inside other fields", "GET", `${GRAPH}/act_1/ads?fields=name,insights.date_preset(last_7d)`],
  // A search that isn't only a SELECT.
  ["a second statement", "POST", `${ADS}/customers/1/googleAds:search`, search("SELECT a FROM b; UPDATE c")],
  ["a second statement on its own line", "POST", `${ADS}/customers/1/googleAds:search`, search("SELECT a FROM b\nUPDATE c SET d = 1")],
  ["a second SELECT", "POST", `${ADS}/customers/1/googleAds:search`, search("SELECT a FROM b SELECT c FROM d")],
  ["a second statement after a quote that never ends", "POST", `${ADS}/customers/1/googleAds:search`, search("SELECT a FROM b WHERE c = 'x UPDATE d")],
  ["a quote left open around a statement", "POST", `${ADS}/customers/1/googleAds:search`, search("SELECT a FROM b WHERE c = 'x UPDATE 'd'")],
  ["a table to write to", "POST", `${ADS}/customers/1/googleAds:search`, search("SELECT a INTO b")],
  ["another statement's word", "POST", `${ADS}/customers/1/googleAds:search`, search("SELECT a FROM b ALTER c")],
  ["a small select", "POST", `${ADS}/customers/1/googleAds:search`, search("select a from b")],
  ["no body", "POST", `${ADS}/customers/1/googleAds:search`],
  ["a body that isn't JSON", "POST", `${ADS}/customers/1/googleAds:search`, "query=SELECT a FROM b"],
  ["a list", "POST", `${ADS}/customers/1/googleAds:search`, "[]"],
  ["null", "POST", `${ADS}/customers/1/googleAds:search`, "null"],
  ["a query that isn't text", "POST", `${ADS}/customers/1/googleAds:search`, '{"query":["SELECT a"]}'],
  ["a query named twice", "POST", `${ADS}/customers/1/googleAds:search`, '{"query":"UPDATE x","query":"SELECT a FROM b"}'],
  ["operations beside the query", "POST", `${ADS}/customers/1/googleAds:search`, '{"query":"SELECT a FROM b","mutateOperations":[{}]}'],
];
const FINE: [Method, string, string?][] = [
  ["POST", `${OAUTH}/token`, "grant_type=refresh_token"], ["POST", `${OAUTH}/revoke`, "token=x"],
  ["GET", `${GMAIL}/profile`], ["GET", `${GMAIL}/messages?${new URLSearchParams({ q: "in:sent subject:\"Our method; new\"", maxResults: "20" })}`], ["GET", `${GMAIL}/messages/18c-a_B?format=metadata&metadataHeaders=Subject&metadataHeaders=From`],
  ["GET", `${GMAIL}/threads/18c?format=metadata`], ["GET", `${GMAIL}/drafts`], ["GET", `${GMAIL}/drafts/r-12`],
  ["GET", `${ADS}/customers:listAccessibleCustomers`], ["POST", `${ADS}/customers/123/googleAds:search`, search("SELECT ad_group.id, asset_set.id FROM ad_group WHERE campaign.name = 'Update \\'set\\'' AND ad_group.status != 'REMOVED'")],
  ["POST", `${ADS}/customers/123/googleAds:search`, JSON.stringify({ query: "SELECT customer.id FROM customer", pageToken: "x" })],
  ["GET", `${GRAPH}/me?fields=id,name`], ["GET", `${GRAPH}/me/permissions`], ["DELETE", `${GRAPH}/me/permissions`], ["GET", `${GRAPH}/act_1/ads?fields=name,effective_status,creative{body,title,video_id}&limit=25`],
  ["GET", `${GRAPH}/123_456/insights?metric=post_clicks`], ["GET", `${GRAPH}/123/insights?fields=impressions,clicks,inline_post_engagement&after=QVFIcost_cpc`], ["GET", `${GRAPH}/act_1/ads?fields=name,insights.date_preset(last_7d){impressions,clicks}`],
  ["GET", `${GMAIL}/messages?${new URLSearchParams({ q: 'in:sent subject:"EAA cost 1//2 spend"' })}`], ["POST", `${ADS}/customers/123/googleAds:search`, search("SELECT metrics.impressions, metrics.clicks, metrics.conversions FROM ad_group_ad WHERE campaign.name = 'Low cost'")], ["GET", `${GRAPH}/oauth/access_token?grant_type=fb_exchange_token&client_id=1&client_secret=s&fb_exchange_token=t`],
];

describe("the guard", () => {
  test.each(WRITES)("refuses %s %s", async (method, url, body) => {
    expect(await problem(ask(url, { method, token: SECRET, body }))).toEqual({ code: "read_only", message: "climbOS only reads from connected accounts." });
    expect(fetched).toHaveBeenCalledTimes(0);
  });
  test.each(TRICKS)("refuses %s", async (_, method, url, body) => {
    expect((await problem(ask(url, { method, token: SECRET, body }))).code).toBe("read_only");
    expect(fetched).toHaveBeenCalledTimes(0);
  });
  test.each(FINE)("lets through %s %s", async (method, url, body) => {
    expect(allowed(method, url, body)).toBe(true);
    expect(await ask(url, { method, body })).toMatchObject({ status: 200, json: { fine: true } });
    expect(fetched).toHaveBeenCalledTimes(1);
  });
  test("every read on the list is tried above, and nothing on it is a write", () => {
    for (const r of READS) expect(FINE.some(([m, u]) => m === r.method && new URL(u).host === r.host && r.path.test(new URL(u).pathname)), `${r.method} ${r.host} ${r.path}`).toBe(true);
    expect(READS.filter((r) => r.method !== "GET").map((r) => `${r.method} ${r.host}`)).toEqual(["POST oauth2.googleapis.com", "POST oauth2.googleapis.com", "POST googleads.googleapis.com", "DELETE graph.facebook.com"]);
  });
  test("other methods are refused, in any case", () => {
    for (const m of ["PUT", "PATCH", "HEAD", "OPTIONS", "get", "Post", ""]) expect(allowed(m, `${GRAPH}/me`)).toBe(false);
  });
  test("a header can't turn a read into a write or carry another token", async () => {
    for (const headers of [{ "X-HTTP-Method-Override": "DELETE" }, { "x-http-method": "POST" }, { "x-method-override": "POST" }, { authorization: "Bearer other" }, { host: "evil.test" }, { "content-type": "application/x-www-form-urlencoded" }, { "login-customer-id": "1\r\nx-http-method-override: DELETE" }]) {
      expect((await problem(ask(`${GMAIL}/messages/abc`, { headers: headers as Record<string, string> }))).code).toBe("read_only");
    }
    expect(fetched).toHaveBeenCalledTimes(0);
    await ask(`${ADS}/customers/1/googleAds:search`, { method: "POST", token: SECRET, body: search("SELECT a FROM b"), headers: { "login-customer-id": "123" } });
    expect(new Headers(fetched.mock.calls[0]![1].headers).get("login-customer-id")).toBe("123");
  });
});

test("a place in Meta's list that only looks like a token inside goes through, a token doesn't", async () => {
  const chance = `QVFIUabcEAA${"b1".repeat(15)}ZD`, token = `EAA${"b1".repeat(15)}`, at = (q: string) => `${GRAPH}/act_1/ads?fields=name&${q}`;
  for (const k of ["after", "before"]) expect(allowed("GET", at(`${k}=${chance}`))).toBe(true);
  for (const q of [`after=${token}`, `after=x%3D${token}`, `after=%2545AA${token.slice(3)}`, `before=${token}`, `after=${chance}&after=${token}`, `since=${chance}`, `fields=${chance}`, `after=ya29.abc`, `after=x&q=${token}`]) expect(allowed("GET", at(q)), q).toBe(false);
  // The connection's own token never leaves in an address, wherever it stands.
  expect((await problem(ask(at(`after=ab${token}`), { token }))).code).toBe("read_only");
  expect(fetched).toHaveBeenCalledTimes(0);
});

describe("asking", () => {
  test("the token goes in a header, never in the address, and a redirect is not followed", async () => {
    await ask(`${GRAPH}/me?fields=id`, { token: METAS });
    const [url, init] = fetched.mock.calls[0]!;
    expect(url).not.toContain(METAS);
    expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${METAS}`);
    expect(init).toMatchObject({ method: "GET", redirect: "error" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
  test("an address that already holds the token is refused, encoded or not", async () => {
    const token = "a/b+c";
    for (const url of [`${GRAPH}/me?x=a/b+c`, `${GRAPH}/me?x=${encodeURIComponent(token)}`]) expect((await problem(ask(url, { token }))).code).toBe("read_only");
    expect(fetched).toHaveBeenCalledTimes(0);
  });
  test("one provider's token never goes to the other", async () => {
    for (const [url, token] of [[`${GRAPH}/me`, "ya29.abc"], [`${GRAPH}/me`, "1//0gabc"], [`${GRAPH}/me`, "GOCSPX-abc"], [`${GMAIL}/profile`, "EAABsbCS"], [`${ADS}/customers:listAccessibleCustomers`, "EAABsbCS"]] as const) expect((await problem(ask(url, { token }))).code, token).toBe("read_only");
    expect(fetched).toHaveBeenCalledTimes(0);
    await ask(`${GRAPH}/me`, { token: "EAABsbCS" });
    expect(fetched).toHaveBeenCalledTimes(1);
  });
  test("a token that could end its header is refused without being named", async () => {
    const p = await problem(ask(`${GRAPH}/me`, { token: "abc\r\nx-http-method-override: DELETE" }));
    expect(p.code).toBe("read_only");
    expect(JSON.stringify(p)).not.toContain("abc");
    expect(fetched).toHaveBeenCalledTimes(0);
  });
  test("a provider that can't be reached is offline, with no address or token in the error", async () => {
    fetched.mockRejectedValue(new Error(`connect ECONNREFUSED ${GRAPH}/me ${METAS}`));
    const p = await problem(ask(`${GRAPH}/me`, { token: METAS }));
    expect(p.code).toBe("offline");
    expect(JSON.stringify(p) + said.join()).not.toMatch(/https?:|facebook\.com\/|secrettoken|ECONNREFUSED/);
  });
  test("a redirect that came back as an answer is offline, not a page to read", async () => {
    fetched.mockResolvedValue(new Response(null, { status: 302, headers: { location: "https://evil.test/" } }));
    expect((await problem(ask(`${GRAPH}/me`, { token: METAS }))).code).toBe("offline");
  });
  test("an answer cut off half way is offline, not an empty one", async () => {
    fetched.mockResolvedValue(new Response(new ReadableStream({ start: (c) => c.error(new Error(`cut ${METAS}`)) })));
    expect((await problem(ask(`${GRAPH}/me`, { token: METAS }))).code).toBe("offline");
  });
  test("a refusal logs the host, status and code, and never the provider's words", async () => {
    fetched.mockResolvedValue(reply({ error: { message: `Bad token ${SECRET} for owner@example.test`, status: "UNAUTHENTICATED" } }, 401));
    expect((await ask(`${GMAIL}/profile`, { token: SECRET })).status).toBe(401);
    expect(said).toEqual(["provider gmail.googleapis.com 401 UNAUTHENTICATED"]);
  });
  test("an answer that isn't JSON is null", async () => {
    fetched.mockResolvedValue(new Response("<html>", { status: 502 }));
    expect(await ask(`${GMAIL}/profile`)).toMatchObject({ status: 502, json: null });
  });
});

describe("a provider's codes in plain words", () => {
  test("only a plain code is taken", () => {
    expect(codeOf({ error: { status: "<script>" } })).toBe("");
    expect(codeOf({ error: "invalid_grant", error_description: "Token for owner@example.test" })).toBe("invalid_grant");
    expect(codeOf({ error: { code: 190, message: "secret" } })).toBe("190");
    expect(codeOf({ error: { code: 403, status: "PERMISSION_DENIED", details: [{ errors: [{ errorCode: { authorizationError: "CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION" } }] }] } })).toBe("CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION");
    for (const x of [null, undefined, "x", 3, [], {}, { error: null }, { error: { code: {} } }, { error: "a b" }, { error: "x".repeat(61) }, { error: { details: [null, { errors: [null, {}] }] } }]) expect(codeOf(x)).toBe("");
    // A token where a code should be is never repeated.
    for (const x of ["ya29.a0AfH6SMBx", "EAABsbCS1iHgBAKZCqZC", "GOCSPX.abc"]) expect(codeOf({ error: x })).toBe("");
  });
  test("sentences", () => {
    expect(sentence("googleAds", 403, "CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION")).toBe("Google hasn’t approved climbOS to read real Google Ads accounts yet. climbOS staff can apply for it.");
    const ended = "This account’s connection has ended. An owner or admin can connect it again in Settings.", busy = "That account has answered too many requests for now. Try again in a few minutes.";
    expect([sentence("gmail", 401, ""), sentence("gmail", 400, "invalid_grant"), sentence("meta", 400, "190")]).toEqual([ended, ended, ended]);
    for (const c of ["4", "17", "32", "613", "80000", "80014"]) expect(sentence("meta", 400, c)).toBe(busy);
    expect(sentence("gmail", 429, "")).toBe(busy);
    expect(sentence("meta", 400, "80015")).toBe("Meta couldn’t be read just now. Try again in a minute.");
    expect(sentence("gmail", 400, "4")).toBe("Google couldn’t be read just now. Try again in a minute.");
  });
  test("a provider has keys only when both are there", () => {
    Object.assign(process.env, { CONNECT_META_ID: "1" });
    expect(keysOf("meta")).toBeNull();
    process.env.CONNECT_META_SECRET = "s";
    expect(keysOf("meta")).toEqual({ id: "1", secret: "s" });
    delete process.env.CONNECT_META_ID; delete process.env.CONNECT_META_SECRET;
  });
});

describe("pretend accounts", () => {
  const post = (path: string, fields: Record<string, string>) => ask(`${OAUTH}${path}`, { method: "POST", body: new URLSearchParams(fields) });
  const claims = (idToken: string) => JSON.parse(atob(idToken.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))) as Record<string, unknown>;
  beforeEach(() => { Object.assign(process.env, { CONNECT_FAKE: "1", SITE_URL: "https://staging.climbos.test" }); });
  afterEach(() => { expect(fetched).toHaveBeenCalledTimes(0); delete process.env.SITE_URL; });

  test("real tokens, codes and refresh tokens are turned away, so nothing real is ever said to be ended", async () => {
    const { revoked } = await import("../convex/fake/oauth"), before = revoked.length;
    const real = [
      post("/revoke", { token: "1//real-token" }), post("/revoke", { token: "" }), post("/revoke", {}), ask(`${OAUTH}/revoke`, { method: "POST" }), ask(`${OAUTH}/revoke`, { method: "POST", body: "token=fake-refresh-1&token=1//real" }),
      post("/token", { grant_type: "refresh_token", refresh_token: "1//real-token" }), post("/token", { grant_type: "authorization_code", code: "4/real" }),
      ask(`${GRAPH}/me/permissions`, { method: "DELETE", token: "EAABreal" }), ask(`${GRAPH}/me/permissions`, { method: "DELETE" }), ask(`${GMAIL}/profile`, { token: "ya29.real" }),
      ask(`${GRAPH}/oauth/access_token?code=AQreal`), ask(`${GRAPH}/oauth/access_token?grant_type=fb_exchange_token&fb_exchange_token=EAABreal`),
    ];
    for (const p of real) { const e = await problem(p); expect(e.code).toBe("pretend"); expect(JSON.stringify(e)).not.toMatch(/real-token|EAAB|ya29|AQreal/); }
    expect(revoked).toHaveLength(before);
    expect(said).toEqual([]);
  });

  test("the guard still stands", async () => {
    expect((await problem(ask(`${GMAIL}/messages/send`, { method: "POST" }))).code).toBe("read_only");
  });
  test("Google trades a code, refreshes and revokes", async () => {
    const { revoked } = await import("../convex/fake/oauth");
    const got = (await post("/token", { grant_type: "authorization_code", code: "fake-code", client_id: "id" })).json as Record<string, string>;
    expect(got).toMatchObject({ access_token: "fake-access-1", refresh_token: "fake-refresh-1", expires_in: 3600 });
    for (const s of [...SCOPES.gmail, ...SCOPES.googleAds]) expect(got.scope!.split(" ")).toContain(s);
    expect(claims(got.id_token!)).toMatchObject({ sub: "fake-sub", email: "owner@example.test", email_verified: true, aud: "id" });
    const none = (await post("/token", { grant_type: "authorization_code", code: "fake-noscope" })).json as Record<string, string>;
    expect(none.scope).toBe("openid email");
    expect((await post("/token", { grant_type: "authorization_code", code: "fake-norefresh" })).json).not.toHaveProperty("refresh_token");
    expect(await post("/token", { grant_type: "authorization_code", code: "fake-other" })).toMatchObject({ status: 400, json: { error: "invalid_grant" } });
    expect((await post("/token", { grant_type: "refresh_token", refresh_token: "fake-refresh-1" })).json).toMatchObject({ access_token: "fake-access-2" });
    expect(await post("/token", { grant_type: "refresh_token", refresh_token: "fake-dead" })).toMatchObject({ status: 400, json: { error: "invalid_grant" } });
    expect((await post("/revoke", { token: "fake-refresh-1" })).status).toBe(200);
    expect(revoked).toContain("fake-refresh-1");
    expect((await post("/revoke", { token: "fake-down" })).status).toBe(503);
    expect(revoked).not.toContain("fake-down");
  });
  test("Meta trades a code for a long token, says what was granted, and forgets", async () => {
    const { revoked } = await import("../convex/fake/oauth");
    const trade = async (q: Record<string, string>) => (await ask(`${GRAPH}/oauth/access_token?${new URLSearchParams(q)}`)).json as { access_token: string; expires_in: number };
    const short = await trade({ client_id: "1", client_secret: "s", code: "fake-code" });
    const long = await trade({ grant_type: "fb_exchange_token", client_id: "1", client_secret: "s", fb_exchange_token: short.access_token });
    expect(long).toMatchObject({ access_token: "fake-meta-long", expires_in: 5_184_000 });
    expect((await ask(`${GRAPH}/me?fields=id,name`, { token: long.access_token })).json).toMatchObject({ id: expect.any(String), name: expect.any(String) });
    expect((await ask(`${GRAPH}/me/permissions`, { token: long.access_token })).json).toEqual({ data: ["ads_read", ...META_POSTS].map((permission) => ({ permission, status: "granted" })) });
    expect((await ask(`${GRAPH}/me/permissions`, { method: "DELETE", token: long.access_token })).json).toEqual({ success: true });
    expect(revoked).toContain("fake-meta-long");
    const no = await trade({ client_id: "1", client_secret: "s", code: "fake-declined" });
    const noLong = await trade({ grant_type: "fb_exchange_token", client_id: "1", client_secret: "s", fb_exchange_token: no.access_token });
    expect((await ask(`${GRAPH}/me/permissions`, { token: noLong.access_token })).json).toEqual({ data: ["ads_read", ...META_POSTS].map((permission) => ({ permission, status: "declined" })) });
    expect((await ask(`${GRAPH}/me`)).status).toBe(401);
  });
  test("anything it doesn't know is a 404", async () => {
    expect((await ask(`${GRAPH}/act_404/unknown`, { token: "fake-meta-long" })).status).toBe(404);
  });
});

describe("pretend accounts on the live site", () => {
  afterEach(() => { delete process.env.SITE_URL; });
  test.each(["https://climbos.app", "https://climbos.app/", "https://CLIMBOS.app", "https://www.climbos.app", undefined])("are ignored, and it is logged once a call: %s", async (site) => {
    process.env.CONNECT_FAKE = "1";
    if (site) process.env.SITE_URL = site;
    await ask(`${OAUTH}/revoke`, { method: "POST", body: new URLSearchParams({ token: SECRET }) });
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(said).toEqual(["CONNECT_FAKE is ignored on the live site"]);
  });
  test("only the exact setting turns them on", () => {
    process.env.SITE_URL = "http://localhost:3000";
    for (const x of ["true", "yes", "0", "1 "]) { process.env.CONNECT_FAKE = x; expect(fakeOn()).toBe(false); }
    process.env.CONNECT_FAKE = "1";
    expect(fakeOn()).toBe(true);
    expect(said).toEqual([]);
  });
});

describe("who gets a token", () => {
  const modules = import.meta.glob("../convex/**/*.ts");
  const start = () => convexTest(schema, modules);
  type T = ReturnType<typeof start>;
  const KEYS = { SEAL_KEY: b64url(new Uint8Array(32).fill(7)), CONNECT_GOOGLE_ID: "g", CONNECT_GOOGLE_SECRET: "gs", CONNECT_META_ID: "m", CONNECT_META_SECRET: "ms" };
  beforeEach(() => { Object.assign(process.env, KEYS); });
  afterEach(() => { for (const k of Object.keys(KEYS)) delete process.env[k]; });

  let n = 0;
  /** Someone signed in, in the team given or in one of their own. */
  async function someone(t: T, role: Role = "owner", team?: Id<"teams">) {
    const token = `session-${++n}`, hash = await sha256(token), now = Date.now();
    return await t.run(async (c) => {
      const user = await c.db.insert("users", { email: `p${n}@example.test`, name: "Ann", staff: false, recovery: [], createdAt: now });
      await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: now, seenAt: now, expiresAt: now + HOUR });
      if (!team) return { token, user, team: await createTeam(c, user, "Ann’s team") };
      await c.db.insert("members", { team, user, role, joinedAt: now });
      return { token, user, team };
    });
  }
  const turn = (t: T, connect: Partial<Record<Provider, boolean>>, by: Id<"users">) => t.run(async (c) => { const s = await c.db.query("settings").first(); if (s) await c.db.patch(s._id, { connect }); else await c.db.insert("settings", { connect, by, updatedAt: Date.now() }); });
  /** What an action hands to withToken: only the mutation it calls. */
  const open = (t: T, a: Parameters<typeof withToken>[1]) => withToken({ runMutation: t.mutation } as unknown as ActionCtx, a);
  const ready = async (which: Provider = "gmail") => {
    const t = start(), owner = await someone(t);
    await turn(t, { gmail: true, googleAds: true, meta: true }, owner.user);
    return { t, owner, id: await seedConnection(t, { team: owner.team, user: owner.user, provider: which }) };
  };
  const GONE = { code: "not_found", message: "That connection isn’t available." };
  afterEach(() => { expect(fetched).toHaveBeenCalledTimes(0); expect(said.join()).not.toMatch(/fake-(access|refresh|meta)/); });

  test("the person who connected it", async () => {
    const { t, owner, id } = await ready();
    expect(await open(t, { ...owner, id, provider: "gmail" })).toMatchObject({ access: "fake-access-1", row: { id, subject: "fake-sub", scopes: SCOPES.gmail } });
    const row = await t.run((c) => c.db.get(id));
    expect(row!.usedAt).toBeGreaterThan(0);
    expect(JSON.stringify(row)).not.toMatch(/fake-access|fake-refresh/);
  });
  test("a Member may use Google Ads and Meta, a Viewer nothing", async () => {
    for (const which of ["googleAds", "meta"] as const) {
      const { t, owner, id } = await ready(which), member = await someone(t, "member", owner.team), viewer = await someone(t, "viewer", owner.team);
      expect((await open(t, { ...member, id, provider: which })).access).toMatch(/^fake-/);
      expect((await problem(open(t, { ...viewer, id, provider: which }))).code).toBe("forbidden");
    }
  });
  test("another Admin can't open someone's mailbox, nor can the Owner", async () => {
    const { t, owner } = await ready(), admin = await someone(t, "admin", owner.team), id = await seedConnection(t, { team: owner.team, user: admin.user, provider: "gmail" });
    for (const p of [owner, await someone(t, "admin", owner.team)]) expect(await problem(open(t, { ...p, id, provider: "gmail" }))).toEqual({ code: "forbidden", message: "Only the person who connected this mailbox can open it." });
    expect((await open(t, { ...admin, id, provider: "gmail" })).access).toBe("fake-access-1");
  });
  test("nobody from another team, whichever team they name", async () => {
    const { t, owner, id } = await ready("googleAds"), other = await someone(t);
    expect((await problem(open(t, { ...other, team: owner.team, id, provider: "googleAds" }))).code).toBe("not_found");
    expect(await problem(open(t, { ...other, id, provider: "googleAds" }))).toEqual(GONE);
  });
  test("a connection can't be opened as another provider's", async () => {
    const { t, owner } = await ready(), admin = await someone(t, "admin", owner.team), id = await seedConnection(t, { team: owner.team, user: owner.user, provider: "gmail" });
    expect(await problem(open(t, { ...admin, id, provider: "googleAds" }))).toEqual(GONE);
  });
  test("a provider that is switched off, or has no keys", async () => {
    const { t, owner, id } = await ready();
    await turn(t, { gmail: false, meta: true }, owner.user);
    expect(await problem(open(t, { ...owner, id, provider: "gmail" }))).toEqual(GONE);
    await turn(t, { gmail: true }, owner.user);
    delete process.env.CONNECT_GOOGLE_SECRET;
    expect(await problem(open(t, { ...owner, id, provider: "gmail" }))).toEqual(GONE);
  });
  test("a connection that has ended or was deleted", async () => {
    const { t, owner, id } = await ready(), old = await seedConnection(t, { team: owner.team, user: owner.user, provider: "gmail", ended: "removed" });
    expect(await problem(open(t, { ...owner, id: old, provider: "gmail" }))).toEqual({ code: "ended", message: "This account’s connection has ended. An owner or admin can connect it again in Settings." });
    await t.run((c) => c.db.delete(id));
    expect(await problem(open(t, { ...owner, id, provider: "gmail" }))).toEqual(GONE);
  });
  test("an API key or a connected app is nobody here", async () => {
    const { t, owner, id } = await ready("googleAds"), now = Date.now();
    await t.run(async (c) => {
      await c.db.insert("apiKeys", { team: owner.team, name: "Key", hash: await sha256("cos_key"), tail: "key", scopes: ["runs:read", "runs:write"], by: owner.user, createdAt: now });
    });
    for (const token of ["cos_key", "cos_at_app"]) expect((await problem(open(t, { ...owner, token, id, provider: "googleAds" }))).code).toBe("signed_out");
  });
  test("a sealed token moved to another team's row doesn't open", async () => {
    const { t, owner, id } = await ready(), other = await someone(t), theirs = await seedConnection(t, { team: other.team, user: other.user, provider: "gmail", access: "fake-access-9" });
    await t.run(async (c) => { await c.db.patch(theirs, { sealed: (await c.db.get(id))!.sealed }); });
    const p = await problem(open(t, { ...other, id: theirs, provider: "gmail" }));
    expect(p).toEqual(GONE);
    expect(JSON.stringify(p)).not.toMatch(/fake-/);
    void owner;
  });
  test("what a row held is never in an error, even when it can't be read", async () => {
    const { t, owner, id } = await ready(), bound = `${owner.team}:gmail:fake-sub`;
    for (const held of [SECRET, "null", '{"access":3}']) {
      const sealed = await seal(held, bound);
      await t.run((c) => c.db.patch(id, { sealed }));
      expect(await problem(open(t, { ...owner, id, provider: "gmail" }))).toEqual(GONE);
    }
    expect(said.join()).not.toContain("secret-token");
  });
  test("600 uses an hour for a team", async () => {
    const { t, owner, id } = await ready();
    await t.run((c) => c.db.insert("limits", { key: `use:${owner.team}`, count: 600, resetsAt: Date.now() + HOUR }));
    expect((await problem(open(t, { ...owner, id, provider: "gmail" }))).code).toBe("slow_down");
  });
});

describe("the way in", () => {
  test("no function that answers with a token can be called from outside", () => {
    const names = Object.keys(web).filter((k) => /^(connections|gmail|googleAds|meta|origins)\./.test(k));
    expect(names).toEqual([
      "connections.on", "connections.begin", "connections.finish", "connections.list", "connections.remove", "connections.switches", "connections.setSwitch",
      "gmail.list", "gmail.take", "gmail.replies", "googleAds.accounts", "googleAds.ads", "googleAds.take", "googleAds.results",
      "meta.accounts", "meta.ads", "meta.take", "meta.results", "meta.pages", "meta.posts", "meta.takePost", "origins.remember", "origins.of",
    ]);
  });
  test("only the guard and the pretend accounts name a provider's address", () => {
    const files = {
      ...import.meta.glob<string>("../convex/**/*.ts", { query: "?raw", import: "default", eager: true }),
      ...import.meta.glob<string>("../../web/src/**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true }),
      ...import.meta.glob<string>("../../runner/src/**/*.ts", { query: "?raw", import: "default", eager: true }),
    };
    for (const part of ["../convex/", "../../web/src/", "../../runner/src/"]) expect(Object.keys(files).filter((f) => f.startsWith(part)).length).toBeGreaterThan(5);
    const found = Object.entries(files).filter(([file, code]) => !file.includes(".test.")
      // The runner asks Google's public page-speed records, and Admin asks whether climbOS's own key for listening works. Neither belongs to a team's account.
      && /googleapis\.com|graph\.facebook\.com/.test(file.endsWith("runner/src/extra.ts") ? code.replaceAll("chromeuxreport.googleapis.com", "") : file.endsWith("web/src/server/actions.ts") ? code.replaceAll("generativelanguage.googleapis.com", "") : code)).map(([file]) => file);
    expect(found.filter((f) => !/convex\/(providers|fake\/\w+)\.ts$/.test(f))).toEqual(["../../web/src/server/google.ts"]);
    expect(found).toContain("../convex/providers.ts");
  });
});
