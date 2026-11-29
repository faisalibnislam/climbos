import { describe, expect, it } from "vitest";
import {
  authorizationUrl,
  blueskyClientMetadata,
  blueskyOriginOk,
  exchangeCode,
  facebookPublisher,
  instagramPublisher,
  linkedinCommentary,
  linkedinPublisher,
  networkForProvider,
  NotConnectedError,
  parseCredentials,
  providerFor,
  PublishError,
  publisherFromCredentials,
  refreshCredentials,
  threadsPublisher,
  xPublisher,
  type FetchLike,
  type FetchResponse,
} from "./index";
import { base64, utf8Bytes } from "./http";

// The package compiles without Node or DOM types; these globals exist in the test runner.
declare const Buffer: { from(s: string, enc?: string): { toString(enc: string): string } };
declare class URLSearchParams {
  constructor(init: string);
  [Symbol.iterator](): Iterator<[string, string]>;
}
declare class URL {
  constructor(url: string);
  origin: string;
  pathname: string;
  searchParams: { get(name: string): string | null };
}

type Call = { url: string; method?: string; headers?: Record<string, string>; body?: string | Uint8Array };
type Reply = { status?: number; json?: unknown; bytes?: Uint8Array; type?: string; headers?: Record<string, string> };

/** A fake fetch: the first route whose key the URL contains (and, with "METHOD ", whose method matches) answers. */
function fakeFetch(routes: [string, (call: Call) => Reply][]) {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    const call = { url, ...init };
    calls.push(call);
    const route = routes.find(([k]) => {
      const [m, path] = k.includes(" ") ? k.split(" ") : [undefined, k];
      return url.includes(path!) && (!m || (init?.method ?? "GET") === m);
    });
    if (!route) throw new Error(`Unexpected request to ${init?.method ?? "GET"} ${url}`);
    const r = route[1](call);
    const status = r.status ?? 200;
    const headers = { "content-type": r.type ?? "application/json", ...(r.headers ?? {}) };
    const res: FetchResponse = {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (n) => headers[n.toLowerCase() as keyof typeof headers] ?? null },
      json: async () => r.json,
      text: async () => JSON.stringify(r.json),
      arrayBuffer: async () => (r.bytes ?? new Uint8Array([1, 2, 3])).buffer as ArrayBuffer,
    };
    return res;
  };
  return { fetch, calls };
}

const formOf = (c: Call) => Object.fromEntries(new URLSearchParams(String(c.body)));
const noSleep = async () => {};
const IMG = "https://cdn.acme.test/photo.jpg";
const VID = "https://cdn.acme.test/clip.mp4";

describe("helpers", () => {
  it("encodes base64 like the standard", () => {
    for (const s of ["", "a", "ab", "abc", "client:secret", "héllo ✓"]) {
      expect(base64(utf8Bytes(s))).toBe(Buffer.from(s, "utf8").toString("base64"));
    }
  });

  it("maps networks to connection providers and back", () => {
    expect(providerFor("x")).toBe("social_x");
    expect(networkForProvider("social_bluesky")).toBe("bluesky");
    expect(networkForProvider("google")).toBeNull();
    expect(networkForProvider("social_myspace")).toBeNull();
  });

  it("reads stored credentials only for the right network", () => {
    const raw = JSON.stringify({ network: "x", accessToken: "t", userId: "1" });
    expect(parseCredentials("x", raw)).toMatchObject({ userId: "1" });
    expect(() => parseCredentials("linkedin", raw)).toThrow(NotConnectedError);
    expect(() => parseCredentials("x", "not json")).toThrow(NotConnectedError);
    expect(() => parseCredentials("x", JSON.stringify({ network: "x", accessToken: "t" }))).toThrow(NotConnectedError);
  });
});

describe("LinkedIn", () => {
  it("escapes reserved characters and keeps hashtags", () => {
    expect(linkedinCommentary("Sale (today) #Spring @ shop_1")).toBe("Sale \\(today\\) {hashtag|\\#|Spring} \\@ shop\\_1");
  });

  it("uploads an image, then creates the post", async () => {
    const { fetch, calls } = fakeFetch([
      [IMG, () => ({ type: "image/jpeg" })],
      ["rest/images?action=initializeUpload", () => ({ json: { value: { uploadUrl: "https://upload.linkedin.test/abc", image: "urn:li:image:9" } } })],
      ["PUT https://upload.linkedin.test/abc", () => ({ status: 201 })],
      ["rest/posts", () => ({ status: 201, json: null, headers: { "x-restli-id": "urn:li:share:77" } })],
    ]);
    const p = linkedinPublisher({ network: "linkedin", author: "urn:li:person:me", accessToken: "tok" }, { fetch });
    const out = await p.publish({ text: "Hello #Spring", media: [{ url: IMG, altText: "A shop" }] });
    expect(out).toEqual({ network: "linkedin", id: "urn:li:share:77", url: "https://www.linkedin.com/feed/update/urn:li:share:77/" });
    const post = calls.find((c) => c.url.endsWith("/rest/posts"))!;
    expect(post.headers).toMatchObject({ authorization: "Bearer tok", "x-restli-protocol-version": "2.0.0" });
    expect(post.headers!["linkedin-version"]).toMatch(/^\d{6}$/);
    expect(JSON.parse(String(post.body))).toMatchObject({
      author: "urn:li:person:me",
      commentary: "Hello {hashtag|\\#|Spring}",
      lifecycleState: "PUBLISHED",
      content: { media: { id: "urn:li:image:9", altText: "A shop" } },
    });
  });

  it("turns a rejected token into a reconnect message", async () => {
    const { fetch } = fakeFetch([["rest/posts", () => ({ status: 401, json: { message: "Invalid access token" } })]]);
    const p = linkedinPublisher({ network: "linkedin", author: "urn:li:person:me", accessToken: "old" }, { fetch });
    await expect(p.publish({ text: "Hi" })).rejects.toMatchObject({ status: 401, message: expect.stringMatching(/Reconnect/) });
  });
});

describe("X", () => {
  it("uploads images with alt text and posts", async () => {
    const { fetch, calls } = fakeFetch([
      [IMG, () => ({ type: "image/png" })],
      ["2/media/upload", () => ({ json: { data: { id: "m1" } } })],
      ["2/media/metadata", () => ({ json: {} })],
      ["2/tweets", () => ({ status: 201, json: { data: { id: "155", text: "Hi" } } })],
    ]);
    const p = xPublisher({ network: "x", userId: "1", username: "acme", accessToken: "tok" }, { fetch });
    expect(await p.publish({ text: "Hi", media: [{ url: IMG, altText: "Logo" }] })).toEqual({ network: "x", id: "155", url: "https://x.com/acme/status/155" });
    const upload = calls.find((c) => c.url.endsWith("/2/media/upload"))!;
    expect(upload.headers!["content-type"]).toMatch(/^multipart\/form-data; boundary=/);
    expect(JSON.parse(String(calls.find((c) => c.url.endsWith("/2/media/metadata"))!.body))).toEqual({ id: "m1", metadata: { alt_text: { text: "Logo" } } });
    expect(JSON.parse(String(calls.find((c) => c.url.endsWith("/2/tweets"))!.body))).toEqual({ text: "Hi", media: { media_ids: ["m1"] } });
  });

  it("refuses posts over the limit before calling X", async () => {
    const { fetch, calls } = fakeFetch([]);
    const p = xPublisher({ network: "x", userId: "1", accessToken: "t" }, { fetch });
    await expect(p.publish({ text: "a".repeat(281) })).rejects.toBeInstanceOf(PublishError);
    expect(calls).toHaveLength(0);
  });
});

describe("Facebook Page", () => {
  it("posts text with the first link as a preview", async () => {
    const { fetch, calls } = fakeFetch([
      ["POST https://graph.facebook.com/v27.0/123/feed", () => ({ json: { id: "123_456" } })],
      ["GET https://graph.facebook.com/v27.0/123_456", () => ({ json: { permalink_url: "https://www.facebook.com/acme/posts/456" } })],
    ]);
    const p = facebookPublisher({ network: "facebook", pageId: "123", pageAccessToken: "page-tok" }, { fetch });
    expect(await p.publish({ text: "Open today, see acme.com/hours" })).toEqual({ network: "facebook", id: "123_456", url: "https://www.facebook.com/acme/posts/456" });
    expect(formOf(calls[0]!)).toEqual({ message: "Open today, see acme.com/hours", access_token: "page-tok", link: "https://acme.com/hours" });
  });

  it("posts several photos as one post", async () => {
    let n = 0;
    const { fetch, calls } = fakeFetch([
      ["/123/photos", () => ({ json: { id: `p${++n}` } })],
      ["/123/feed", () => ({ json: { id: "123_9" } })],
      ["GET", () => ({ status: 500, json: {} })],
    ]);
    const p = facebookPublisher({ network: "facebook", pageId: "123", pageAccessToken: "t" }, { fetch });
    const out = await p.publish({ text: "Two", media: [{ url: IMG }, { url: `${IMG}?2`, altText: "Second" }] });
    expect(out.url).toBe("https://www.facebook.com/123_9");
    expect(formOf(calls[1]!)).toMatchObject({ published: "false", alt_text_custom: "Second" });
    expect(formOf(calls[2]!)).toMatchObject({ "attached_media[0]": '{"media_fbid":"p1"}', "attached_media[1]": '{"media_fbid":"p2"}' });
  });
});

describe("Instagram", () => {
  it("needs media", async () => {
    const p = instagramPublisher({ network: "instagram", igUserId: "17", accessToken: "t" }, { fetch: fakeFetch([]).fetch, sleep: noSleep });
    await expect(p.publish({ text: "Hi" })).rejects.toThrow(/at least one image or video/);
  });

  it("creates a container, waits until it is ready, then publishes", async () => {
    let checks = 0;
    const { fetch, calls } = fakeFetch([
      ["POST https://graph.facebook.com/v27.0/17/media_publish", () => ({ json: { id: "IG1" } })],
      ["POST https://graph.facebook.com/v27.0/17/media", () => ({ json: { id: "C1" } })],
      ["GET https://graph.facebook.com/v27.0/C1", () => ({ json: { status_code: ++checks < 2 ? "IN_PROGRESS" : "FINISHED" } })],
      ["GET https://graph.facebook.com/v27.0/IG1", () => ({ json: { permalink: "https://www.instagram.com/p/abc/" } })],
    ]);
    const p = instagramPublisher({ network: "instagram", igUserId: "17", accessToken: "t" }, { fetch, sleep: noSleep });
    expect(await p.publish({ text: "Caption", media: [{ url: VID }] })).toEqual({ network: "instagram", id: "IG1", url: "https://www.instagram.com/p/abc/" });
    expect(formOf(calls[0]!)).toMatchObject({ media_type: "REELS", video_url: VID, caption: "Caption" });
    expect(checks).toBe(2);
  });

  it("stops when Instagram can't process the media", async () => {
    const { fetch } = fakeFetch([
      ["POST https://graph.facebook.com/v27.0/17/media", () => ({ json: { id: "C1" } })],
      ["GET https://graph.facebook.com/v27.0/C1", () => ({ json: { status_code: "ERROR" } })],
    ]);
    const p = instagramPublisher({ network: "instagram", igUserId: "17", accessToken: "t" }, { fetch, sleep: noSleep });
    await expect(p.publish({ text: "x", media: [{ url: IMG }] })).rejects.toThrow(/couldn't process/);
  });
});

describe("Threads", () => {
  it("posts a carousel with alt text", async () => {
    let n = 0;
    const { fetch, calls } = fakeFetch([
      ["POST https://graph.threads.net/v1.0/42/threads_publish", () => ({ json: { id: "T9" } })],
      ["POST https://graph.threads.net/v1.0/42/threads", () => ({ json: { id: `c${++n}` } })],
      ["GET https://graph.threads.net/v1.0/c", () => ({ json: { status: "FINISHED" } })],
      ["GET https://graph.threads.net/v1.0/T9", () => ({ json: { permalink: "https://www.threads.net/@acme/post/x" } })],
    ]);
    const p = threadsPublisher({ network: "threads", userId: "42", accessToken: "t" }, { fetch, sleep: noSleep });
    const out = await p.publish({ text: "Both", media: [{ url: IMG, altText: "One" }, { url: `${IMG}?2` }] });
    expect(out.url).toBe("https://www.threads.net/@acme/post/x");
    expect(formOf(calls[0]!)).toMatchObject({ media_type: "IMAGE", is_carousel_item: "true", alt_text: "One" });
    const carousel = calls.filter((c) => c.url.endsWith("/42/threads"))[2]!;
    expect(formOf(carousel)).toMatchObject({ media_type: "CAROUSEL", children: "c1,c2", text: "Both" });
  });

  it("builds from stored credentials", () => {
    expect(publisherFromCredentials({ network: "threads", userId: "1", accessToken: "t" }, { fetch: fakeFetch([]).fetch }).network).toBe("threads");
  });
});

describe("OAuth", () => {
  const client = { clientId: "cid", clientSecret: "shh", redirectUri: "http://localhost:3101/api/connections/social/x/callback" };
  const NOW = () => new Date("2026-12-01T00:00:00Z");

  it("builds consent URLs with state, scopes and PKCE", () => {
    const x = new URL(authorizationUrl("x", client, "st", "chal"));
    expect(x.origin).toBe("https://x.com");
    expect(x.searchParams.get("code_challenge_method")).toBe("S256");
    expect(x.searchParams.get("scope")).toContain("offline.access");
    expect(() => authorizationUrl("x", client, "st")).toThrow(/PKCE/);
    expect(new URL(authorizationUrl("linkedin", client, "st")).searchParams.get("scope")).toBe("openid profile w_member_social");
    expect(new URL(authorizationUrl("facebook", client, "st")).pathname).toBe("/v27.0/dialog/oauth");
    expect(new URL(authorizationUrl("threads", client, "st")).searchParams.get("state")).toBe("st");
  });

  it("exchanges an X code with Basic auth and the verifier", async () => {
    const { fetch, calls } = fakeFetch([
      ["2/oauth2/token", () => ({ json: { access_token: "at", refresh_token: "rt", expires_in: 7200, scope: "tweet.write users.read" } })],
      ["2/users/me", () => ({ json: { data: { id: "9", username: "acme" } } })],
    ]);
    const [acct] = await exchangeCode("x", client, "code1", { fetch, codeVerifier: "ver", now: NOW });
    expect(acct).toMatchObject({ network: "x", externalId: "9", label: "@acme", credentials: { accessToken: "at", refreshToken: "rt", expiresAt: "2026-12-01T02:00:00.000Z" } });
    expect(calls[0]!.headers!.authorization).toBe(`Basic ${Buffer.from("cid:shh").toString("base64")}`);
    expect(formOf(calls[0]!)).toMatchObject({ code: "code1", code_verifier: "ver", grant_type: "authorization_code" });
  });

  it("turns a Meta login into one account per Page and linked Instagram", async () => {
    const { fetch } = fakeFetch([
      ["fb_exchange_token", () => ({ json: { access_token: "long" } })],
      ["oauth/access_token", () => ({ json: { access_token: "short" } })],
      ["me/accounts", () => ({ json: { data: [{ id: "p1", name: "Acme", access_token: "pt", instagram_business_account: { id: "ig1", username: "acme" } }, { id: "p2", name: "Other", access_token: "pt2" }] } })],
    ]);
    const accounts = await exchangeCode("facebook", client, "c", { fetch });
    expect(accounts.map((a) => [a.network, a.externalId, a.label])).toEqual([
      ["facebook", "p1", "Acme"],
      ["instagram", "ig1", "@acme"],
      ["facebook", "p2", "Other"],
    ]);
  });

  it("refreshes X tokens close to expiry and leaves fresh ones alone", async () => {
    const { fetch, calls } = fakeFetch([["2/oauth2/token", () => ({ json: { access_token: "new", refresh_token: "rt2", expires_in: 7200 } })]]);
    const base = { network: "x" as const, userId: "1", accessToken: "old", refreshToken: "rt" };
    expect(await refreshCredentials({ ...base, expiresAt: "2026-12-01T01:00:00Z" }, { x: client }, { fetch, now: NOW })).toBeNull();
    const fresh = await refreshCredentials({ ...base, expiresAt: "2026-12-01T00:02:00Z" }, { x: client }, { fetch, now: NOW });
    expect(fresh).toMatchObject({ accessToken: "new", refreshToken: "rt2" });
    expect(formOf(calls[0]!)).toMatchObject({ grant_type: "refresh_token", refresh_token: "rt" });
    await expect(refreshCredentials({ ...base, expiresAt: "2026-11-30T00:00:00Z" }, {}, { fetch, now: NOW })).rejects.toMatchObject({ status: 401 });
  });

  it("opens Bluesky through an OAuth session and refuses old app-password connections", async () => {
    expect(() => parseCredentials("bluesky", JSON.stringify({ network: "bluesky", identifier: "acme.bsky.social", appPassword: "abcd-efgh-ijkl-mnop" }))).toThrow(NotConnectedError);
    const creds = parseCredentials("bluesky", JSON.stringify({ network: "bluesky", did: "did:plc:me", handle: "acme.bsky.social", session: { tokenSet: {} } }));
    expect(creds).toMatchObject({ did: "did:plc:me" });
    const { fetch } = fakeFetch([]);
    await expect(publisherFromCredentials(creds, { fetch }).publish({ text: "Hi" })).rejects.toBeInstanceOf(NotConnectedError);
    const pds = fakeFetch([["createRecord", () => ({ json: { uri: "at://did:plc:me/app.bsky.feed.post/1", cid: "c" } })]]);
    const opened: string[] = [];
    const p = publisherFromCredentials(creds, {
      fetch,
      blueskySession: async (c) => {
        opened.push(c.network === "bluesky" ? c.did : "");
        return { did: c.did, handle: c.handle, pds: "https://pds.test", xrpc: (path, init) => pds.fetch(`https://pds.test${path}`, init) };
      },
    });
    expect(await p.publish({ text: "Hi" })).toEqual({ network: "bluesky", id: "at://did:plc:me/app.bsky.feed.post/1", url: "https://bsky.app/profile/acme.bsky.social/post/1" });
    expect(opened).toEqual(["did:plc:me"]);
  });
});

describe("Bluesky OAuth client metadata", () => {
  it("describes a confidential web client on the public origin", () => {
    const m = blueskyClientMetadata("https://climbos.app/");
    expect(m.client_id).toBe("https://climbos.app/api/connections/bluesky/client-metadata.json");
    expect(m.redirect_uris).toEqual(["https://climbos.app/api/connections/bluesky/callback"]);
    expect(m.jwks_uri).toBe("https://climbos.app/api/connections/bluesky/jwks.json");
    expect(m.scope).toBe("atproto transition:generic");
    expect(m).toMatchObject({ token_endpoint_auth_method: "private_key_jwt", token_endpoint_auth_signing_alg: "ES256", dpop_bound_access_tokens: true, client_uri: "https://climbos.app" });
  });

  it("refuses origins the spec doesn't allow for a web client_id", () => {
    for (const o of ["http://climbos.app", "https://climbos.app:8443", "https://localhost", "https://climbos.app/app", "", undefined]) expect(blueskyOriginOk(o)).toBe(false);
    expect(blueskyOriginOk("https://staging.climbos.app")).toBe(true);
  });
});
