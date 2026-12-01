// Common Crawl's copy of a site (commoncrawl.ts) and the website reader's
// "couldn't read it" marker it hangs on. No network: collinfo.json, the CDX
// lines and the WARC record are recorded answers for plausible.io
// (CC-MAIN-2026-47, recorded 2026-12-01).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { archiveFetch, cdxQueryUrl, describeArchive, fetchCapture, findCaptures, pageKey, parseCdxLines, parseCollinfo, parseWarcRecord, readArchivedSite, type Capture } from "./commoncrawl";
import { gunzipSync } from "node:zlib";
import { enrichCompanyPeople } from "./people";
import { memorySourceCache } from "./source-cache";
import { fakeFetch, fixture } from "./test-helpers";
import { enrichFromWebsite, looksLikeBotWall } from "./website";

const collinfo = fixture("commoncrawl/collinfo.json");
const cdx = fixture("commoncrawl/cdx-plausible.io.jsonl");
const warc = readFileSync(new URL("./fixtures/commoncrawl/warc-plausible-home.warc.gz", import.meta.url));
const crawls = parseCollinfo(collinfo);
const captures = parseCdxLines(cdx);
const home = captures.find((c) => c.url === "https://plausible.io/")!;
const homes = captures.filter((c) => c.url === "https://plausible.io/");
const noSleep = async () => undefined;
const ts = homes.map((h) => h.timestamp).sort().reverse()[0]!;
const newestHome = `${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)}T${ts.slice(8, 10)}:${ts.slice(10, 12)}:${ts.slice(12, 14)}Z`;

/** The index server and the data server, answering from the recordings. */
function ccServer(opts: { slowDownFirst?: boolean; cdxStatus?: number } = {}) {
  let slowed = false;
  const calls: { url: string; range: string | null }[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const range = new Headers(init?.headers).get("range");
    calls.push({ url, range });
    if (url === "https://index.commoncrawl.org/collinfo.json") return new Response(collinfo, { status: 200 });
    if (url.startsWith(crawls[0]!.cdxApi)) {
      if (opts.slowDownFirst && !slowed) {
        slowed = true;
        return new Response("slow down", { status: 503 });
      }
      return new Response(opts.cdxStatus ? "No Captures found" : cdx, { status: opts.cdxStatus ?? 200 });
    }
    if (url.startsWith("https://index.commoncrawl.org/")) return new Response("No Captures found", { status: 404 });
    // Every capture of the home page answers with the recorded record (of 6 November).
    if (homes.some((h) => url === `https://data.commoncrawl.org/${h.filename}` && range === `bytes=${h.offset}-${h.offset + h.length - 1}`)) return new Response(warc, { status: 206 });
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { fetch: impl, calls };
}

describe("the index", () => {
  it("lists crawls newest first", () => {
    expect(crawls[0]).toMatchObject({ id: "CC-MAIN-2026-47", name: "November 2026 Index", cdxApi: "https://index.commoncrawl.org/CC-MAIN-2026-47-index" });
    expect(crawls.map((c) => c.id)).toEqual([...crawls.map((c) => c.id)].sort().reverse());
  });

  it("asks for a domain's distinct HTML pages that answered 200", () => {
    const u = new URL(cdxQueryUrl(crawls[0]!, "plausible.io"));
    expect(u.searchParams.get("matchType")).toBe("domain");
    expect(u.searchParams.getAll("filter")).toEqual(["=status:200", "~mime:text/html"]);
    expect(u.searchParams.get("collapse")).toBe("urlkey");
  });

  it("reads CDX lines, skipping anything that isn't a capture in a crawl file", () => {
    expect(captures.length).toBe(25);
    expect(home).toMatchObject({ timestamp: "20261106164230", offset: 381997252, length: 14137, status: 200, encoding: "UTF-8" });
    expect(parseCdxLines(`not json\n{"url":"https://x.com/","timestamp":"20261106164230","filename":"/etc/passwd","offset":"1","length":"2"}\n`)).toEqual([]);
  });

  it("finds the newest crawl with pages for the domain, waits out a slow-down, and caches the list", async () => {
    const { fetch, calls } = ccServer({ slowDownFirst: true });
    const cache = memorySourceCache();
    const found = await findCaptures("https://www.plausible.io/x", { fetch, cache, sleep: noSleep });
    expect(found?.crawl.id).toBe("CC-MAIN-2026-47");
    expect(found?.captures.length).toBe(25);
    expect(calls.filter((c) => c.url.includes("-index?")).length).toBe(2);
    const n = calls.length;
    await findCaptures("plausible.io", { fetch, cache, sleep: noSleep });
    expect(calls.length).toBe(n);
  });

  it("tries the three newest crawls, then gives up with null", async () => {
    const { fetch, calls } = ccServer({ cdxStatus: 404 });
    expect(await findCaptures("nowhere.example", { fetch, sleep: noSleep })).toBeNull();
    expect(calls.filter((c) => c.url.includes("-index?")).length).toBe(3);
  });
});

describe("WARC records", () => {
  it("reads a recorded response record: target, status, headers and the page", () => {
    const rec = parseWarcRecord(gunzipSync(warc));
    expect(rec.targetUri).toBe("https://plausible.io/");
    expect(rec.date).toBe("2026-11-06T16:42:30Z");
    expect(rec.status).toBe(200);
    expect(rec.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(new TextDecoder().decode(rec.body).slice(0, 15)).toBe("<!DOCTYPE html>");
  });

  it("fetches one by byte range", async () => {
    const { fetch, calls } = ccServer();
    const rec = await fetchCapture(home, { fetch });
    expect(rec.status).toBe(200);
    expect(calls[0]!.range).toBe(`bytes=${home.offset}-${home.offset + home.length - 1}`);
  });

  it("refuses records that aren't responses", () => {
    expect(() => parseWarcRecord(new TextEncoder().encode("WARC/1.0\r\nWARC-Type: request\r\n\r\nGET / HTTP/1.1\r\n\r\n"))).toThrow(/Not a response/);
  });
});

describe("the archive fetch", () => {
  const caps: Capture[] = [home, { ...home, url: "https://plausible.io/contact", offset: 1, length: 10 }];

  it("redirects another form of a captured address to it, and 404s anything not captured", async () => {
    const f = archiveFetch(caps, { liveRobots: false });
    const r = await f("https://www.plausible.io/");
    expect(r.status).toBe(301);
    expect(r.headers.get("location")).toBe("https://plausible.io/");
    expect((await f("https://plausible.io/team")).status).toBe(404);
    expect((await f("https://plausible.io/robots.txt")).status).toBe(404);
    expect(pageKey("http://www.Plausible.io/contact/")).toBe("plausible.io/contact");
  });
});

describe("reading a site from the archive", () => {
  it("runs the website reader over Common Crawl's pages and marks the facts with the source", async () => {
    const { fetch } = ccServer();
    const pages: string[] = [];
    const site = await readArchivedSite("plausible.io", "blocked", { fetch, sleep: noSleep, liveRobots: false, cache: memorySourceCache(), onPage: (p) => pages.push(p.url) });
    expect(site).not.toBeNull();
    expect(site!.facts.title).toMatch(/Plausible Analytics/);
    expect(site!.facts.url).toBe("https://plausible.io/");
    expect(site!.facts.unreachable).toBeUndefined();
    expect(site!.archive).toMatchObject({ source: "commoncrawl", crawl: "CC-MAIN-2026-47", capturedAt: newestHome, reason: "blocked" });
    expect(site!.facts.archived?.pages[0]).toEqual({ url: "https://plausible.io/", capturedAt: newestHome });
    expect(describeArchive(site!.archive)).toBe("Read from Common Crawl's copy (November 2026 crawl, 1 page) because the site turned our reader away.");
  });
});

describe("the website reader says when it couldn't read the site", () => {
  it("marks a site that doesn't answer as down", async () => {
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect((await enrichFromWebsite("https://down.example", { fetch: down, timeBudgetMs: 2000 })).unreachable).toBe("down");
  });

  it("marks a 403 or a firewall's challenge page as blocked, but not a robots.txt refusal", async () => {
    const blocked = fakeFetch({ "https://blocked.example/robots.txt": { status: 404 }, "https://blocked.example/": { status: 403, body: "<html>Forbidden</html>" } });
    expect((await enrichFromWebsite("https://blocked.example", { fetch: blocked.fetch, timeBudgetMs: 2000 })).unreachable).toBe("blocked");
    const wall = fakeFetch({ "https://wall.example/robots.txt": { status: 404 }, "https://wall.example/": { status: 200, body: "<html><head><title>Just a moment...</title></head><body>Checking</body></html>" } });
    expect((await enrichFromWebsite("https://wall.example", { fetch: wall.fetch, timeBudgetMs: 2000 })).unreachable).toBe("blocked");
    const refused = fakeFetch({ "https://private.example/robots.txt": { status: 200, body: "User-agent: *\nDisallow: /", headers: { "content-type": "text/plain" } } });
    expect((await enrichFromWebsite("https://private.example", { fetch: refused.fetch, timeBudgetMs: 2000 })).unreachable).toBeUndefined();
    expect(looksLikeBotWall(200, "<html><head><title>Acme</title></head></html>")).toBe(false);
  });
});

describe("enrichment", () => {
  it("falls back to the archive when the live site is blocked, and logs Common Crawl as the source", async () => {
    const blocked = fakeFetch({ "https://plausible.io/robots.txt": { status: 404 }, "https://plausible.io/": { status: 403 } });
    const { fetch: cc } = ccServer();
    const r = await enrichCompanyPeople(
      { name: "Plausible", website: "https://plausible.io" },
      { fetch: blocked.fetch, archive: (url, reason) => readArchivedSite(url, reason, { fetch: cc, sleep: noSleep, liveRobots: false }) },
    );
    expect(r.facts?.archived?.source).toBe("commoncrawl");
    expect(r.facts?.title).toMatch(/Plausible/);
    const step = r.log.find((l) => l.source === "commoncrawl");
    expect(step).toMatchObject({ ok: true, confidence: 0.7 });
    expect(step?.note).toMatch(/Common Crawl's copy/);
  });

  it("notes when Common Crawl has no copy, and carries on", async () => {
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    const r = await enrichCompanyPeople({ name: "Gone", website: "https://gone.example" }, { fetch: down, archive: async () => null });
    expect(r.facts?.unreachable).toBe("down");
    expect(r.log.find((l) => l.source === "commoncrawl")?.note).toMatch(/no copy/);
  });
});
