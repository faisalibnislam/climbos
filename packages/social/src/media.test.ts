// Media rules and video publishing, all against a fake fetch.
import { describe, expect, it } from "vitest";
import {
  BLUESKY_VIDEO_SERVICE,
  blueskyPublisher,
  linkedinPublisher,
  LINKEDIN_VERSION,
  RULES,
  threadsPublisher,
  UNKNOWN_POST_ID,
  validatePost,
  xPublisher,
  type BlueskySession,
  type FetchLike,
  type FetchResponse,
  type Media,
} from "./index";

declare class TextDecoder {
  decode(b: Uint8Array): string;
}
declare class URL {
  constructor(url: string);
  searchParams: { get(name: string): string | null };
}
declare class URLSearchParams {
  constructor(init: string);
  [Symbol.iterator](): Iterator<[string, string]>;
}

type Call = { url: string; method?: string; headers?: Record<string, string>; body?: string | Uint8Array };
type Reply = { status?: number; json?: unknown; bytes?: Uint8Array; type?: string; headers?: Record<string, string> };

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
    const headers: Record<string, string> = { "content-type": r.type ?? "application/json", ...(r.headers ?? {}) };
    const res: FetchResponse = {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (n) => headers[n.toLowerCase()] ?? null },
      json: async () => r.json,
      text: async () => JSON.stringify(r.json),
      arrayBuffer: async () => (r.bytes ?? new Uint8Array([1, 2, 3])).buffer as ArrayBuffer,
    };
    return res;
  };
  return { fetch, calls };
}

const noSleep = async () => {};
const VID = "https://cdn.acme.test/clip.mp4";
const codes = (network: Parameters<typeof validatePost>[1], media: Media[]) => validatePost("Hi", network, media).map((p) => p.code);

describe("media checks", () => {
  it("checks formats, sizes, lengths and shapes per network", () => {
    expect(codes("instagram", [{ url: "https://c.test/a.png", mime: "image/png", altText: "a" }])).toContain("media_format");
    expect(codes("x", [{ url: "https://c.test/a.jpg", mime: "image/jpeg", bytes: 6_000_000, altText: "a" }])).toContain("media_too_large");
    expect(codes("x", [{ url: "https://c.test/a.gif", mime: "image/gif", bytes: 6_000_000, altText: "a" }])).not.toContain("media_too_large");
    expect(codes("bluesky", [{ url: "https://c.test/v", mime: "video/quicktime" }])).toContain("media_format");
    expect(codes("bluesky", [{ url: "https://c.test/v", mime: "video/mp4", durationSeconds: 11 * 60 }])).toContain("video_too_long");
    expect(codes("linkedin", [{ url: "https://c.test/v", mime: "video/mp4", durationSeconds: 2 }])).toContain("video_too_short");
    expect(codes("linkedin", [{ url: "https://c.test/v", mime: "video/mp4", bytes: 10_000 }])).toContain("media_too_small");
    expect(codes("threads", [{ url: "https://c.test/v", mime: "video/mp4", bytes: 1_200_000_000 }])).toContain("media_too_large");
    expect(codes("instagram", [{ url: "https://c.test/a.jpg", mime: "image/jpeg", width: 1000, height: 2000, altText: "a" }])).toContain("media_aspect");
    expect(codes("instagram", [{ url: "https://c.test/a.jpg", mime: "image/jpeg", width: 1080, height: 1350, altText: "a" }])).toEqual([]);
    expect(codes("facebook", [{ url: "https://c.test/v", mime: "video/mp4", bytes: 5_000_000_000, durationSeconds: 3600 }])).toEqual([]);
  });

  it("checks alt text against each network's limit, only where it is sent", () => {
    const long = "a".repeat(1001);
    expect(codes("x", [{ url: "https://c.test/a.jpg", altText: long }])).toContain("alt_text_too_long");
    expect(codes("linkedin", [{ url: "https://c.test/a.jpg", altText: long }])).not.toContain("alt_text_too_long");
    expect(codes("linkedin", [{ url: "https://c.test/a.jpg", altText: "a".repeat(RULES.linkedin.maxAltText! + 1) }])).toContain("alt_text_too_long");
    // Instagram sends no alt text for Reels, so a long one there isn't a problem; Threads does send it.
    expect(codes("instagram", [{ url: VID, altText: long }])).not.toContain("alt_text_too_long");
    expect(codes("threads", [{ url: VID, altText: long }])).toContain("alt_text_too_long");
  });

  it("counts carousel items", () => {
    const many = Array.from({ length: 21 }, (_, i) => ({ url: `https://c.test/${i}.jpg`, altText: "a" }));
    expect(codes("instagram", many)).toContain("too_many_items");
    expect(codes("instagram", many.slice(0, 20))).not.toContain("too_many_items");
  });
});

/** A stand-in for the OAuth client's session, adding the DPoP-bound headers the real one would. */
const oauthSession = (fetch: FetchLike, pds = "https://pds.test"): BlueskySession => ({
  did: "did:plc:me",
  handle: "acme.bsky.social",
  pds,
  xrpc: (path, init) => fetch(`${pds}${path}`, { ...init, headers: { ...init?.headers, authorization: "DPoP at", dpop: "proof" } }),
});

describe("Bluesky video", () => {
  it("uploads through the video service with a PDS service token, waits for the blob and embeds it", async () => {
    const blob = { $type: "blob", ref: { $link: "bafyvid" }, mimeType: "video/mp4", size: 3 };
    let polls = 0;
    const { fetch, calls } = fakeFetch([
      [VID, () => ({ type: "video/mp4" })],
      ["com.atproto.server.getServiceAuth", () => ({ json: { token: "svc-token" } })],
      ["app.bsky.video.uploadVideo", () => ({ json: { jobStatus: { jobId: "j1", did: "did:plc:me", state: "JOB_STATE_CREATED" } } })],
      ["app.bsky.video.getJobStatus", () => ({ json: { jobStatus: { jobId: "j1", did: "did:plc:me", state: ++polls < 2 ? "JOB_STATE_ENCODING" : "JOB_STATE_COMPLETED", ...(polls >= 2 ? { blob } : {}) } } })],
      ["com.atproto.repo.createRecord", () => ({ json: { uri: "at://did:plc:me/app.bsky.feed.post/3kv", cid: "c" } })],
    ]);
    const p = blueskyPublisher({ session: oauthSession(fetch, "https://morel.us-east.host.bsky.network"), fetch, sleep: noSleep, now: () => new Date("2026-12-01T09:00:00Z") });
    await p.publish({ text: "Watch", media: [{ url: VID, mime: "video/mp4", altText: "A tour", width: 1080, height: 1920 }] });

    const auth = new URL(calls.find((c) => c.url.includes("getServiceAuth"))!.url);
    expect(auth.searchParams.get("aud")).toBe("did:web:morel.us-east.host.bsky.network");
    expect(auth.searchParams.get("lxm")).toBe("com.atproto.repo.uploadBlob");
    expect(Number(auth.searchParams.get("exp"))).toBe(Date.parse("2026-12-01T09:30:00Z") / 1000);
    const up = calls.find((c) => c.url.includes("uploadVideo"))!;
    expect(up.url.startsWith(`${BLUESKY_VIDEO_SERVICE}/xrpc/app.bsky.video.uploadVideo?did=did%3Aplc%3Ame&name=`)).toBe(true);
    expect(up.headers).toEqual({ authorization: "Bearer svc-token", "content-type": "video/mp4" });
    // The PDS session token never goes to the video service.
    expect(calls.filter((c) => c.url.includes("video.bsky.app")).every((c) => !c.headers?.authorization?.startsWith("DPoP") && !c.headers?.dpop)).toBe(true);
    expect(calls.find((c) => c.url.includes("getServiceAuth"))!.headers?.authorization).toBe("DPoP at");
    const record = JSON.parse(calls.find((c) => c.url.endsWith("createRecord"))!.body as string).record;
    expect(record.embed).toEqual({ $type: "app.bsky.embed.video", video: blob, alt: "A tour", aspectRatio: { width: 1080, height: 1920 } });
  });

  it("stops on a failed job", async () => {
    const { fetch } = fakeFetch([
      [VID, () => ({ type: "video/mp4" })],
      ["getServiceAuth", () => ({ json: { token: "t" } })],
      ["uploadVideo", () => ({ json: { jobStatus: { jobId: "j", state: "JOB_STATE_FAILED", error: "validation_failure" } } })],
    ]);
    await expect(blueskyPublisher({ session: oauthSession(fetch), fetch, sleep: noSleep }).publish({ text: "", media: [{ url: VID }] })).rejects.toThrow(
      /couldn't process the video: validation_failure/,
    );
  });
});

describe("LinkedIn video", () => {
  it("uploads each part without the token, finalizes with the ETags, waits and posts", async () => {
    let checks = 0;
    const { fetch, calls } = fakeFetch([
      [VID, () => ({ type: "video/mp4", bytes: new Uint8Array(10) })],
      [
        "rest/videos?action=initializeUpload",
        () => ({
          json: {
            value: {
              video: "urn:li:video:V1",
              uploadToken: "",
              uploadInstructions: [
                { uploadUrl: "https://upload.linkedin.test/p1", firstByte: 0, lastByte: 5 },
                { uploadUrl: "https://upload.linkedin.test/p2", firstByte: 6, lastByte: 9 },
              ],
            },
          },
        }),
      ],
      ["upload.linkedin.test/p1", () => ({ headers: { etag: "e1" } })],
      ["upload.linkedin.test/p2", () => ({ headers: { etag: "e2" } })],
      ["rest/videos?action=finalizeUpload", () => ({ json: {} })],
      ["GET https://api.linkedin.com/rest/videos/", () => ({ json: { status: ++checks < 2 ? "PROCESSING" : "AVAILABLE" } })],
      ["rest/posts", () => ({ status: 201, headers: { "x-restli-id": "urn:li:share:9" } })],
    ]);
    const p = linkedinPublisher({ network: "linkedin", author: "urn:li:person:me", accessToken: "tok" }, { fetch, sleep: noSleep });
    expect((await p.publish({ text: "Tour", media: [{ url: VID }] })).id).toBe("urn:li:share:9");

    const init = calls.find((c) => c.url.includes("initializeUpload"))!;
    expect(init.headers!["linkedin-version"]).toBe(LINKEDIN_VERSION);
    expect(JSON.parse(String(init.body))).toEqual({ initializeUploadRequest: { owner: "urn:li:person:me", fileSizeBytes: 10, uploadCaptions: false, uploadThumbnail: false } });
    const parts = calls.filter((c) => c.url.startsWith("https://upload.linkedin.test/"));
    expect(parts.map((c) => (c.body as Uint8Array).byteLength)).toEqual([6, 4]);
    expect(parts.every((c) => c.method === "PUT" && !c.headers?.authorization)).toBe(true);
    expect(JSON.parse(String(calls.find((c) => c.url.includes("finalizeUpload"))!.body))).toEqual({
      finalizeUploadRequest: { video: "urn:li:video:V1", uploadToken: "", uploadedPartIds: ["e1", "e2"] },
    });
    expect(calls.find((c) => c.url.includes("/rest/videos/"))!.url).toBe("https://api.linkedin.com/rest/videos/urn%3Ali%3Avideo%3AV1");
    expect(JSON.parse(String(calls.find((c) => c.url.endsWith("rest/posts"))!.body)).content).toEqual({ media: { id: "urn:li:video:V1" } });
  });

  it("stops when LinkedIn can't process the video", async () => {
    const { fetch } = fakeFetch([
      [VID, () => ({ type: "video/mp4" })],
      ["initializeUpload", () => ({ json: { value: { video: "urn:li:video:V", uploadInstructions: [{ uploadUrl: "https://u.test/1", firstByte: 0, lastByte: 2 }] } } })],
      ["u.test/1", () => ({ headers: { etag: "e" } })],
      ["finalizeUpload", () => ({ json: {} })],
      ["GET https://api.linkedin.com/rest/videos/", () => ({ json: { status: "PROCESSING_FAILED", processingFailureReason: "Bad codec" } })],
    ]);
    const p = linkedinPublisher({ network: "linkedin", author: "urn:li:person:me", accessToken: "tok" }, { fetch, sleep: noSleep });
    await expect(p.publish({ text: "x", media: [{ url: VID }] })).rejects.toThrow(/couldn't process the video: Bad codec/);
  });
});

describe("X video", () => {
  it("uploads in chunks, waits for processing and posts", async () => {
    const size = 4 * 1024 * 1024 + 10;
    let status = 0;
    const { fetch, calls } = fakeFetch([
      [VID, () => ({ type: "video/mp4", bytes: new Uint8Array(size) })],
      ["2/media/upload/initialize", () => ({ json: { data: { id: "77", media_key: "7_77" } } })],
      ["2/media/upload/77/append", () => ({ json: {} })],
      ["2/media/upload/77/finalize", () => ({ json: { data: { id: "77", processing_info: { state: "pending", check_after_secs: 1 } } } })],
      ["GET https://api.x.com/2/media/upload?command=STATUS", () => ({ json: { data: { id: "77", processing_info: { state: ++status < 2 ? "in_progress" : "succeeded" } } } })],
      ["2/tweets", () => ({ status: 201, json: { data: { id: "9" } } })],
    ]);
    const p = xPublisher({ network: "x", userId: "1", accessToken: "tok" }, { fetch, sleep: noSleep });
    await p.publish({ text: "Clip", media: [{ url: VID, altText: "Not sent for video" }] });
    expect(JSON.parse(String(calls.find((c) => c.url.endsWith("initialize"))!.body))).toEqual({ media_type: "video/mp4", total_bytes: size, media_category: "tweet_video" });
    const appends = calls.filter((c) => c.url.endsWith("/append"));
    expect(appends).toHaveLength(2);
    expect(new TextDecoder().decode((appends[1]!.body as Uint8Array).slice(0, 200))).toMatch(/name="segment_index"\r\n\r\n1\r\n/);
    expect(calls.some((c) => c.url.includes("metadata"))).toBe(false);
    expect(JSON.parse(String(calls.find((c) => c.url.endsWith("2/tweets"))!.body))).toEqual({ text: "Clip", media: { media_ids: ["77"] } });
  });

  it("sends only media and media_category with an image", async () => {
    const { fetch, calls } = fakeFetch([
      ["photo.jpg", () => ({ type: "image/jpeg" })],
      ["2/media/upload", () => ({ json: { data: { id: "m1" } } })],
      ["2/tweets", () => ({ status: 201, json: { data: { id: "9" } } })],
    ]);
    await xPublisher({ network: "x", userId: "1", accessToken: "tok" }, { fetch }).publish({ text: "Hi", media: [{ url: "https://c.test/photo.jpg" }] });
    const body = new TextDecoder().decode(calls.find((c) => c.url.endsWith("2/media/upload"))!.body as Uint8Array);
    expect(body).toMatch(/name="media_category"\r\n\r\ntweet_image/);
    expect(body).not.toMatch(/media_type/);
  });
});

describe("Threads video", () => {
  it("sends alt text with a video container", async () => {
    const { fetch, calls } = fakeFetch([
      ["POST https://graph.threads.net/v1.0/5/threads_publish", () => ({ json: { id: "T1" } })],
      ["POST https://graph.threads.net/v1.0/5/threads", () => ({ json: { id: "C1" } })],
      ["GET https://graph.threads.net/v1.0/C1", () => ({ json: { status: "FINISHED" } })],
      ["GET https://graph.threads.net/v1.0/T1", () => ({ json: { permalink: "https://www.threads.net/@acme/post/x" } })],
    ]);
    await threadsPublisher({ network: "threads", userId: "5", accessToken: "t" }, { fetch, sleep: noSleep }).publish({ text: "Tour", media: [{ url: VID, altText: "A walk round" }] });
    expect(Object.fromEntries(new URLSearchParams(String(calls[0]!.body)))).toMatchObject({ media_type: "VIDEO", video_url: VID, alt_text: "A walk round", text: "Tour" });
  });
});

// ---------------------------------------------------------------------------
// Memory: capped downloads, ranged chunk uploads, and posts that went out without an id
// ---------------------------------------------------------------------------

const MB = 1_000_000;
const pattern = (start: number, len: number) => Uint8Array.from({ length: len }, (_, i) => (start + i) % 251);

/** A media host that honours Range: answers bytes=a-b with 206 and just those bytes. Records each range served. */
function rangeHost(size: number, type = "video/mp4") {
  const served: { start: number; end: number }[] = [];
  const reply = (call: Call): Reply => {
    const m = /^bytes=(\d+)-(\d+)$/.exec(call.headers?.range ?? "");
    if (!m) throw new Error(`A whole-file download of ${call.url}`);
    const start = Number(m[1]);
    const end = Math.min(Number(m[2]), size - 1);
    served.push({ start, end });
    return { status: 206, type, bytes: pattern(start, end - start + 1), headers: { "content-range": `bytes ${start}-${end}/${size}` } };
  };
  return { reply, served };
}

/** A response whose body streams `chunks` (sizes in bytes); counts what was read and whether it was cancelled. */
function streamed(chunks: number[], headers: Record<string, string> = {}) {
  const state = { reads: 0, cancelled: false, arrayBuffer: false };
  const all: Record<string, string> = { "content-type": "image/jpeg", ...headers };
  const res: FetchResponse = {
    ok: true,
    status: 200,
    headers: { get: (n) => all[n.toLowerCase()] ?? null },
    json: async () => ({}),
    text: async () => "",
    arrayBuffer: async () => {
      state.arrayBuffer = true;
      return new ArrayBuffer(chunks.reduce((a, b) => a + b, 0));
    },
    body: {
      getReader: () => ({
        read: async () => {
          const n = chunks[state.reads++];
          return n === undefined ? { done: true } : { done: false, value: new Uint8Array(n) };
        },
        cancel: async () => {
          state.cancelled = true;
        },
      }),
    },
  };
  return { res, state };
}

describe("media downloads are capped", () => {
  it("refuses a file whose Content-Length is over the cap without reading it", async () => {
    const big = streamed([1], { "content-length": String(16 * MB) });
    const fetch: FetchLike = async () => big.res;
    await expect(xPublisher({ network: "x", userId: "1", accessToken: "t" }, { fetch }).publish({ text: "Hi", media: [{ url: "https://c.test/a.jpg" }] })).rejects.toThrow(
      "X images must be 15 MB or smaller.",
    );
    expect(big.state.reads).toBe(0);
    expect(big.state.arrayBuffer).toBe(false);
  });

  it("stops a stream as soon as it passes the cap, with no Content-Length", async () => {
    const big = streamed(Array.from({ length: 100 }, () => MB));
    const calls: string[] = [];
    const fetch: FetchLike = async (url) => {
      calls.push(url);
      return big.res;
    };
    await expect(xPublisher({ network: "x", userId: "1", accessToken: "t" }, { fetch }).publish({ text: "Hi", media: [{ url: "https://c.test/a.jpg" }] })).rejects.toThrow(
      "X images must be 15 MB or smaller.",
    );
    expect(big.state.reads).toBe(16);
    expect(big.state.cancelled).toBe(true);
    expect(big.state.arrayBuffer).toBe(false);
    expect(calls).toEqual(["https://c.test/a.jpg"]); // nothing was uploaded
  });

  it("caps Bluesky downloads too, from the Content-Length", async () => {
    const { fetch, calls } = fakeFetch([[VID, () => ({ type: "video/mp4", headers: { "content-length": String(400 * MB) } })]]);
    await expect(blueskyPublisher({ session: oauthSession(fetch), fetch, sleep: noSleep }).publish({ text: "", media: [{ url: VID }] })).rejects.toThrow(
      /Bluesky videos must be \d+ MB or smaller\./,
    );
    expect(calls.map((c) => c.url)).toEqual([VID]);
  });

  it("refuses a video over 150 MB from the size probe, before starting an upload", async () => {
    const host = rangeHost(151 * MB);
    const { fetch, calls } = fakeFetch([[VID, host.reply]]);
    await expect(xPublisher({ network: "x", userId: "1", accessToken: "t" }, { fetch, sleep: noSleep }).publish({ text: "", media: [{ url: VID }] })).rejects.toThrow(
      "X videos must be 150 MB or smaller.",
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]!.headers).toEqual({ range: "bytes=0-0" });
  });

  it("refuses a big file from a host that ignores Range, from its Content-Length", async () => {
    const { fetch, calls } = fakeFetch([[VID, () => ({ type: "video/mp4", headers: { "content-length": String(200 * MB) } })]]);
    const p = linkedinPublisher({ network: "linkedin", author: "urn:li:person:me", accessToken: "tok" }, { fetch, sleep: noSleep });
    await expect(p.publish({ text: "x", media: [{ url: VID }] })).rejects.toThrow("LinkedIn videos must be 150 MB or smaller.");
    expect(calls).toHaveLength(1);
  });
});

describe("chunked video uploads fetch one range at a time", () => {
  it("X: sizes the file with a Range probe and fetches each 4 MB chunk just before sending it", async () => {
    const size = 2 * 4 * 1024 * 1024 + 123;
    const host = rangeHost(size);
    const order: string[] = [];
    const { fetch, calls } = fakeFetch([
      [VID, (c) => (order.push(`get ${c.headers?.range}`), host.reply(c))],
      ["2/media/upload/initialize", () => ({ json: { data: { id: "77" } } })],
      ["2/media/upload/77/append", () => (order.push("append"), { json: {} })],
      ["2/media/upload/77/finalize", () => ({ json: { data: { id: "77" } } })],
      ["2/tweets", () => ({ status: 201, json: { data: { id: "9" } } })],
    ]);
    await xPublisher({ network: "x", userId: "1", accessToken: "tok" }, { fetch, sleep: noSleep }).publish({ text: "Clip", media: [{ url: VID }] });

    expect(JSON.parse(String(calls.find((c) => c.url.endsWith("initialize"))!.body)).total_bytes).toBe(size);
    expect(host.served.map((r) => r.end - r.start + 1)).toEqual([1, 4 * 1024 * 1024, 4 * 1024 * 1024, 123]);
    expect(order).toEqual(["get bytes=0-0", "get bytes=0-4194303", "append", "get bytes=4194304-8388607", "append", "get bytes=8388608-8388730", "append"]);
    // Each append carries exactly the bytes of its range.
    const last = calls.filter((c) => c.url.endsWith("/append"))[2]!.body as Uint8Array;
    const at = new TextDecoder().decode(last).indexOf("application/octet-stream\r\n\r\n") + "application/octet-stream\r\n\r\n".length;
    expect(Array.from(last.slice(at, at + 123))).toEqual(Array.from(pattern(8388608, 123)));
  });

  it("LinkedIn: fetches each part's byte range on demand", async () => {
    const host = rangeHost(10);
    const order: string[] = [];
    const { fetch, calls } = fakeFetch([
      [VID, (c) => (order.push(`get ${c.headers?.range}`), host.reply(c))],
      [
        "rest/videos?action=initializeUpload",
        () => ({
          json: {
            value: {
              video: "urn:li:video:V1",
              uploadInstructions: [
                { uploadUrl: "https://upload.linkedin.test/p1", firstByte: 0, lastByte: 5 },
                { uploadUrl: "https://upload.linkedin.test/p2", firstByte: 6, lastByte: 9 },
              ],
            },
          },
        }),
      ],
      ["upload.linkedin.test/p1", () => (order.push("put p1"), { headers: { etag: "e1" } })],
      ["upload.linkedin.test/p2", () => (order.push("put p2"), { headers: { etag: "e2" } })],
      ["rest/videos?action=finalizeUpload", () => ({ json: {} })],
      ["GET https://api.linkedin.com/rest/videos/", () => ({ json: { status: "AVAILABLE" } })],
      ["rest/posts", () => ({ status: 201, headers: { "x-restli-id": "urn:li:share:9" } })],
    ]);
    const p = linkedinPublisher({ network: "linkedin", author: "urn:li:person:me", accessToken: "tok" }, { fetch, sleep: noSleep });
    await p.publish({ text: "Tour", media: [{ url: VID }] });
    expect(JSON.parse(String(calls.find((c) => c.url.includes("initializeUpload"))!.body)).initializeUploadRequest.fileSizeBytes).toBe(10);
    expect(order).toEqual(["get bytes=0-0", "get bytes=0-5", "put p1", "get bytes=6-9", "put p2"]);
    const parts = calls.filter((c) => c.url.startsWith("https://upload.linkedin.test/"));
    expect(parts.map((c) => Array.from(c.body as Uint8Array))).toEqual([Array.from(pattern(0, 6)), Array.from(pattern(6, 4))]);
  });
});

describe("a post the network took but gave no id for", () => {
  it("X: a 2xx without an id (or without JSON) is published with an unknown id", async () => {
    for (const reply of [{ status: 201, json: {} }, { status: 201, json: undefined }]) {
      const { fetch } = fakeFetch([["2/tweets", () => reply]]);
      const out = await xPublisher({ network: "x", userId: "1", accessToken: "tok", username: "acme" }, { fetch }).publish({ text: "Hi" });
      expect(out).toEqual({ network: "x", id: UNKNOWN_POST_ID, idUnknown: true, url: "https://x.com/acme" });
    }
    const failing: FetchLike = async () => ({
      ok: true,
      status: 201,
      headers: { get: () => null },
      json: async () => {
        throw new Error("Unexpected end of JSON input");
      },
      text: async () => "",
      arrayBuffer: async () => new ArrayBuffer(0),
    });
    expect((await xPublisher({ network: "x", userId: "1", accessToken: "tok" }, { fetch: failing }).publish({ text: "Hi" })).idUnknown).toBe(true);
  });

  it("LinkedIn: a 2xx without the post URN header is published with an unknown id", async () => {
    const { fetch } = fakeFetch([["rest/posts", () => ({ status: 201 })]]);
    const out = await linkedinPublisher({ network: "linkedin", author: "urn:li:person:me", accessToken: "tok" }, { fetch }).publish({ text: "Hi" });
    expect(out).toEqual({ network: "linkedin", id: UNKNOWN_POST_ID, idUnknown: true });
  });

  it("Threads and Bluesky: a 2xx publish without an id is published with an unknown id", async () => {
    const t = fakeFetch([
      ["POST https://graph.threads.net/v1.0/5/threads_publish", () => ({ json: {} })],
      ["POST https://graph.threads.net/v1.0/5/threads", () => ({ json: { id: "C1" } })],
      ["GET https://graph.threads.net/v1.0/C1", () => ({ json: { status: "FINISHED" } })],
    ]);
    expect(await threadsPublisher({ network: "threads", userId: "5", accessToken: "t" }, { fetch: t.fetch, sleep: noSleep }).publish({ text: "Hi" })).toEqual({
      network: "threads",
      id: UNKNOWN_POST_ID,
      idUnknown: true,
    });
    const b = fakeFetch([["com.atproto.repo.createRecord", () => ({ json: {} })]]);
    const out = await blueskyPublisher({ session: oauthSession(b.fetch), fetch: b.fetch }).publish({ text: "Hi" });
    expect(out).toMatchObject({ network: "bluesky", id: UNKNOWN_POST_ID, idUnknown: true });
  });

  it("still fails on a non-2xx answer", async () => {
    const { fetch } = fakeFetch([["2/tweets", () => ({ status: 503, json: { title: "Service Unavailable" } })]]);
    await expect(xPublisher({ network: "x", userId: "1", accessToken: "tok" }, { fetch }).publish({ text: "Hi" })).rejects.toThrow(/X said no \(503\)/);
  });
});
