import { describe, expect, it } from "vitest";
import {
  NETWORKS,
  NotConnectedError,
  PublishError,
  RULES,
  adaptPost,
  bestTimes,
  blueskyFacets,
  blueskyPublisher,
  countLength,
  findHashtags,
  findLinks,
  findMentions,
  nextBestSlot,
  publisherFor,
  utf8Length,
  validatePost,
  type BlueskySession,
  type FetchLike,
  type FetchResponse,
} from "./index";

const codes = (text: string, network: Parameters<typeof validatePost>[1], media: Parameters<typeof validatePost>[2] = []) =>
  validatePost(text, network, media).map((p) => p.code);

describe("text", () => {
  it("finds links, hashtags and mentions", () => {
    const t = "New menu at https://acme.com/menu, or acme.co.uk! #food #Leeds2026 @ana.bsky.social mail me@acme.com. Node.js is not a link.";
    expect(findLinks(t).map((l) => l.value)).toEqual(["https://acme.com/menu", "acme.co.uk"]);
    expect(findHashtags(t).map((h) => h.value)).toEqual(["#food", "#Leeds2026"]);
    expect(findMentions(t).map((m) => m.value)).toEqual(["@ana.bsky.social"]);
    expect(findHashtags("https://acme.com/#top and #1 but #real").map((h) => h.value)).toEqual(["#real"]);
  });

  it("counts like each network", () => {
    expect(countLength("hello", "linkedin")).toBe(5);
    expect(countLength("👍🏽", "bluesky")).toBe(1);
    expect(countLength("👍🏽", "linkedin")).toBe(4);
    // X: links are 23, emoji 2, CJK 2.
    expect(countLength(`see https://example.com/${"a".repeat(80)}`, "x")).toBe(4 + 23);
    expect(countLength("👍 日本", "x")).toBe(2 + 1 + 4);
    expect(utf8Length("é👍")).toBe(2 + 4);
  });
});

describe("validatePost", () => {
  it("passes a normal post", () => {
    for (const n of NETWORKS) {
      const media = n === "instagram" ? [{ url: "https://cdn.test/a.jpg", altText: "Our shop" }] : [];
      expect(validatePost("Open this Saturday, 9 to 5.", n, media).filter((p) => p.severity === "error")).toEqual([]);
    }
  });

  it("catches length per network", () => {
    const long = "a ".repeat(160).trim(); // 319 characters
    expect(codes(long, "x")).toContain("too_long");
    expect(codes(long, "bluesky")).toContain("too_long");
    expect(codes(long, "threads")).not.toContain("too_long");
    const msg = validatePost(long, "bluesky").find((p) => p.code === "too_long")!.message;
    expect(msg).toBe("Bluesky allows 300 characters; this is 319. Cut 19.");
  });

  it("checks media rules", () => {
    expect(codes("Hi", "instagram")).toContain("needs_media");
    const five = Array.from({ length: 5 }, (_, i) => ({ url: `https://cdn.test/${i}.png`, altText: "x" }));
    expect(codes("Hi", "x", five)).toContain("too_many_images");
    expect(codes("Hi", "linkedin", five)).not.toContain("too_many_images");
    expect(codes("Hi", "x", [{ url: "https://cdn.test/a.png", altText: "a" }, { url: "https://cdn.test/b.mp4" }])).toContain("mixed_media");
    expect(codes("Hi", "x", [{ url: "http://cdn.test/a.png", altText: "a" }])).toContain("media_not_https");
    expect(codes("Hi", "x", [{ url: "https://cdn.test/a.png" }])).toContain("missing_alt_text");
  });

  it("checks hashtags, mentions and links", () => {
    expect(codes("Hi #one #two", "threads")).toContain("too_many_hashtags");
    expect(codes("Hi #one", "threads")).toEqual([]);
    const tags = Array.from({ length: 31 }, (_, i) => `#t${i}a`).join(" ");
    expect(codes(tags, "instagram", [{ url: "https://cdn.test/a.jpg", altText: "a" }])).toContain("too_many_hashtags");
    expect(codes("#a #b #c #d", "linkedin")).toContain("many_hashtags");
    const people = Array.from({ length: 21 }, (_, i) => `@user${i}`).join(" ");
    expect(codes(people, "instagram", [{ url: "https://cdn.test/a.jpg", altText: "a" }])).toContain("too_many_mentions");
    expect(codes("a.com b.com c.com d.com e.com f.com", "threads")).toContain("too_many_links");
    const ig = validatePost("Shop at acme.com", "instagram", [{ url: "https://cdn.test/a.jpg", altText: "a" }]);
    expect(ig.find((p) => p.code === "links_not_clickable")?.severity).toBe("warning");
  });

  it("flags an empty post", () => {
    expect(codes("   ", "linkedin")).toEqual(["empty"]);
  });
});

describe("adaptPost", () => {
  it("leaves short text alone", () => {
    expect(adaptPost("Hello there  ", "x")).toEqual({ text: "Hello there", trimmed: false });
  });

  it("trims at a word boundary and fits", () => {
    const text = "word ".repeat(80).trim();
    for (const n of ["x", "bluesky"] as const) {
      const a = adaptPost(text, n);
      expect(a.trimmed).toBe(true);
      expect(a.text.endsWith("word…")).toBe(true);
      expect(countLength(a.text, n)).toBeLessThanOrEqual(RULES[n].maxLength);
    }
  });

  it("never cuts through a link or an emoji", () => {
    const link = `https://example.com/${"x".repeat(60)}`;
    const text = `${"a".repeat(250)} ${link} more`;
    const a = adaptPost(text, "bluesky");
    expect(a.text).not.toContain("https://");
    expect(a.text.endsWith("a…")).toBe(true);
    const emoji = "👍🏽".repeat(400);
    const e = adaptPost(emoji, "bluesky");
    expect(countLength(e.text, "bluesky")).toBe(300);
    expect(e.text.endsWith("👍🏽…")).toBe(true);
  });
});

describe("bestTimes", () => {
  it("returns marked defaults for every network and business type", () => {
    for (const n of NETWORKS) {
      for (const b of ["ecommerce", "local_services", "agency", "saas", "b2b", "other"] as const) {
        const t = bestTimes(n, b);
        expect(t.isDefault).toBe(true);
        expect(t.windows.length).toBeGreaterThan(0);
        expect(t.note).toMatch(/not measured/);
        for (const w of t.windows) for (const h of w.hours) expect(h >= 0 && h <= 23).toBe(true);
      }
    }
    expect(bestTimes("linkedin", "b2b").windows[0]!.days).toEqual([2, 3, 4]);
  });

  it("finds the next slot", () => {
    // 2026-11-29 is a Sunday. LinkedIn for B2B starts Tuesday at 8.
    expect(nextBestSlot("linkedin", "b2b", { year: 2026, month: 11, day: 29, hour: 10 })).toEqual({ year: 2026, month: 12, day: 1, hour: 8 });
    // Tuesday 9:00 → 12:00 the same day.
    expect(nextBestSlot("linkedin", "b2b", { year: 2026, month: 12, day: 1, hour: 9 })).toEqual({ year: 2026, month: 12, day: 1, hour: 12 });
  });
});

// ---------------------------------------------------------------------------
// Publishers, with a fake fetch
// ---------------------------------------------------------------------------

type Call = { url: string; method?: string; headers?: Record<string, string>; body?: string | Uint8Array };

function fakeFetch(routes: Record<string, (call: Call) => { status?: number; json?: unknown; bytes?: Uint8Array; type?: string }>) {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    const call = { url, ...init };
    calls.push(call);
    const key = Object.keys(routes).find((k) => url.includes(k));
    if (!key) throw new Error(`Unexpected request to ${url}`);
    const r = routes[key]!(call);
    const status = r.status ?? 200;
    const res: FetchResponse = {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (n) => (n.toLowerCase() === "content-type" ? (r.type ?? "application/json") : null) },
      json: async () => r.json,
      text: async () => JSON.stringify(r.json),
      arrayBuffer: async () => (r.bytes ?? new Uint8Array()).buffer as ArrayBuffer,
    };
    return res;
  };
  return { fetch, calls };
}

/** A stand-in for the OAuth client's session: it adds the DPoP-bound headers the real one would. */
const oauthSession = (fetch: FetchLike, pds = "https://pds.test"): BlueskySession => ({
  did: "did:plc:me",
  handle: "acme.bsky.social",
  pds,
  xrpc: (path, init) => fetch(`${pds}${path}`, { ...init, headers: { ...init?.headers, authorization: "DPoP at-123", dpop: "proof" } }),
});
const NOW = () => new Date("2026-12-01T09:00:00.000Z");

describe("blueskyPublisher", () => {
  it("creates a post with link and tag facets through the OAuth session", async () => {
    const { fetch, calls } = fakeFetch({
      "com.atproto.identity.resolveHandle": () => ({ json: { did: "did:plc:ana" } }),
      "com.atproto.repo.createRecord": () => ({ json: { uri: "at://did:plc:me/app.bsky.feed.post/3kabc", cid: "bafy" } }),
    });
    const p = blueskyPublisher({ session: oauthSession(fetch), fetch, now: NOW });
    const text = "Café open ☕ https://acme.com/menu #coffee with @ana.bsky.social";
    const result = await p.publish({ text, langs: ["en"] });
    expect(result).toEqual({ network: "bluesky", id: "at://did:plc:me/app.bsky.feed.post/3kabc", url: "https://bsky.app/profile/acme.bsky.social/post/3kabc" });

    expect(calls.some((c) => c.url.includes("createSession"))).toBe(false);
    const create = calls.find((c) => c.url.endsWith("com.atproto.repo.createRecord"))!;
    expect(create.url).toBe("https://pds.test/xrpc/com.atproto.repo.createRecord");
    expect(create.headers?.authorization).toBe("DPoP at-123");
    const body = JSON.parse(create.body as string);
    expect(body.repo).toBe("did:plc:me");
    expect(body.collection).toBe("app.bsky.feed.post");
    expect(body.record.createdAt).toBe("2026-12-01T09:00:00.000Z");
    expect(body.record.langs).toEqual(["en"]);
    // "Café open ☕ " is 5 + 1 + 4 + 1 + 3 + 1 = 15 bytes (é is 2, ☕ is 3).
    expect(body.record.facets).toEqual([
      { index: { byteStart: 15, byteEnd: 36 }, features: [{ $type: "app.bsky.richtext.facet#link", uri: "https://acme.com/menu" }] },
      { index: { byteStart: 37, byteEnd: 44 }, features: [{ $type: "app.bsky.richtext.facet#tag", tag: "coffee" }] },
      { index: { byteStart: 50, byteEnd: 66 }, features: [{ $type: "app.bsky.richtext.facet#mention", did: "did:plc:ana" }] },
    ]);
  });

  it("uploads images and embeds them", async () => {
    const { fetch, calls } = fakeFetch({
      "cdn.test": () => ({ bytes: new Uint8Array([1, 2, 3]), type: "image/png" }),
      "com.atproto.repo.uploadBlob": () => ({ json: { blob: { $type: "blob", ref: { $link: "bafyimg" }, mimeType: "image/png", size: 3 } } }),
      "com.atproto.repo.createRecord": () => ({ json: { uri: "at://did:plc:me/app.bsky.feed.post/3kimg", cid: "bafy" } }),
    });
    const p = blueskyPublisher({ session: oauthSession(fetch), fetch });
    await p.publish({ text: "New stock", media: [{ url: "https://cdn.test/a.png", altText: "Shelves" }] });
    const upload = calls.find((c) => c.url.endsWith("uploadBlob"))!;
    expect(upload.url).toBe("https://pds.test/xrpc/com.atproto.repo.uploadBlob");
    expect(upload.headers?.["content-type"]).toBe("image/png");
    const record = JSON.parse(calls.find((c) => c.url.endsWith("createRecord"))!.body as string).record;
    expect(record.embed).toEqual({ $type: "app.bsky.embed.images", images: [{ alt: "Shelves", image: { $type: "blob", ref: { $link: "bafyimg" }, mimeType: "image/png", size: 3 } }] });
  });

  it("explains failures in plain English and refuses invalid posts before any request", async () => {
    const bad = fakeFetch({ "createRecord": () => ({ status: 401, json: { error: "invalid_token" } }) });
    await expect(blueskyPublisher({ session: oauthSession(bad.fetch), fetch: bad.fetch }).publish({ text: "Hi" })).rejects.toMatchObject({
      message: "Bluesky signed climbOS out of this account. Reconnect it.",
      status: 401,
    });
    const none = fakeFetch({});
    await expect(blueskyPublisher({ session: oauthSession(none.fetch), fetch: none.fetch }).publish({ text: "a".repeat(301) })).rejects.toBeInstanceOf(PublishError);
    expect(none.calls).toHaveLength(0);
  });

  it("skips mentions it can't resolve", async () => {
    const facets = await blueskyFacets("hi @nobody.bsky.social", async () => null);
    expect(facets).toEqual([]);
  });
});

describe("other publishers", () => {
  it("throw not connected yet", async () => {
    for (const n of NETWORKS.filter((x) => x !== "bluesky")) {
      await expect(publisherFor(n).publish({ text: "Hi" })).rejects.toBeInstanceOf(NotConnectedError);
    }
    await expect(publisherFor("linkedin").publish({ text: "Hi" })).rejects.toThrow("Posting to LinkedIn is not connected yet.");
    await expect(publisherFor("bluesky").publish({ text: "Hi" })).rejects.toThrow(/not connected yet/);
  });
});
