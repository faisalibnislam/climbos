// Common Crawl's link rank (cc-ranks.ts). No network: the rank file is the
// recorded head of cc-main-2026-sep-oct-nov-domain-ranks.txt.gz (its first
// 399 domains) and the release list a recorded excerpt of the web graph page.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";
import { buildRankIndex, fingerprint, newestRelease, rankCandidates, rankFileUrl, RankIndex, RankStore, reverseHost, WEBGRAPH_PAGE } from "./cc-ranks";
import { checkSite } from "./site-metrics";
import { describeRank } from "./vitals";

const head = readFileSync(new URL("./__fixtures__/crux/domain-ranks-head.txt.gz", import.meta.url));
const links = readFileSync(new URL("./__fixtures__/crux/web-graphs-links.html", import.meta.url), "utf8");
const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "cc-ranks-"));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe("names", () => {
  it("tries the longest name first at the domain level, the host and its www twin at the host level", () => {
    expect(rankCandidates("https://shop.acme.co.uk/x", "domain")).toEqual(["shop.acme.co.uk", "acme.co.uk", "co.uk"]);
    expect(rankCandidates("www.acme.com", "domain")).toEqual(["acme.com"]);
    expect(rankCandidates("acme.com", "host")).toEqual(["acme.com", "www.acme.com"]);
    expect(rankCandidates("nonsense", "domain")).toEqual([]);
    expect(reverseHost("www.acme.com")).toBe("com.acme.www");
  });

  it("fingerprints are stable and differ between names", () => {
    const enc = new TextEncoder();
    expect(fingerprint(enc.encode("com.acme"))).toEqual(fingerprint(enc.encode("com.acme")));
    expect(fingerprint(enc.encode("com.acme"))).not.toEqual(fingerprint(enc.encode("com.acmf")));
  });

  it("finds the newest release on the web graph page (recorded)", () => {
    expect(newestRelease(links)).toBe("cc-main-2026-sep-oct-nov");
    expect(newestRelease("nothing here")).toBeNull();
    expect(rankFileUrl("cc-main-2026-sep-oct-nov", "domain")).toBe("https://data.commoncrawl.org/projects/hyperlinkgraph/cc-main-2026-sep-oct-nov/domain/cc-main-2026-sep-oct-nov-domain-ranks.txt.gz");
  });
});

describe("the index", () => {
  it("builds from the published file format and answers ranks (recorded head of the real file)", async () => {
    const dir = tmp();
    const gz = join(dir, "ranks.txt.gz");
    writeFileSync(gz, head);
    const out = join(dir, "idx");
    const built = await buildRankIndex({ path: gz }, out, { release: "cc-main-2026-sep-oct-nov", level: "domain" });
    expect(built.count).toBe(399);
    expect(built.indexBytes).toBe(399 * 8 + 65_537 * 4);
    expect(existsSync(join(out, "tmp"))).toBe(false);
    const idx = (await RankIndex.open(out))!;
    expect(await idx.lookup("googleapis.com")).toMatchObject({ source: "Common Crawl", name: "googleapis.com", rank: 1, of: 399, level: "domain" });
    // A subdomain resolves to its registered domain; www is ignored.
    expect((await idx.lookup("https://www.bbc.co.uk/news"))?.rank).toBe(99);
    expect((await idx.lookup("media.giphy.com"))?.rank).toBe(399);
    expect(await idx.lookup("not-in-the-graph.example")).toBeNull();
    await idx.close();
  });

  it("reads lines without a trailing newline, skips the header and broken lines", async () => {
    const dir = tmp();
    const src = gzipSync("#harmonicc_pos\t#harmonicc_val\t#pr_pos\t#pr_val\t#host_rev\n1\t9\t2\t0.1\tcom.alpha\n\nbroken\n2\t8\t1\t0.2\tcom.beta");
    writeFileSync(join(dir, "r.gz"), src);
    const r = await buildRankIndex({ path: join(dir, "r.gz") }, join(dir, "i"), { release: "t", level: "host" });
    expect(r.count).toBe(2);
    const idx = (await RankIndex.open(join(dir, "i")))!;
    expect((await idx.lookup("beta.com"))?.rank).toBe(2);
    expect((await idx.lookup("alpha.com"))?.rank).toBe(1);
    await idx.close();
  });

  it("describes a rank in words", () => {
    expect(describeRank({ source: "Common Crawl", release: "r", level: "domain", name: "a.com", rank: 1599, of: 145_593_231, topPercent: 0.0011 })).toBe("#1,599 of 145.6 million sites (top 0.01%)");
    expect(describeRank({ source: "Common Crawl", release: "r", level: "domain", name: "a.com", rank: 30_000_000, of: 145_593_231, topPercent: 20.6 })).toBe("#30,000,000 of 145.6 million sites (top 21%)");
  });
});

describe("the store", () => {
  /** Common Crawl's data server: the release page, then the rank file in two pieces with a "slow down" in between. */
  function ccServer() {
    const calls: { url: string; range: string | null }[] = [];
    let n = 0;
    const impl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const range = new Headers(init?.headers).get("range");
      calls.push({ url, range });
      if (url === WEBGRAPH_PAGE) return new Response(links, { status: 200 });
      if (url !== rankFileUrl("cc-main-2026-sep-oct-nov", "domain")) return new Response("no", { status: 404 });
      n++;
      if (n === 1) return new Response(head.subarray(0, 4000), { status: 200, headers: { "content-length": String(head.length) } }); // cut short
      if (n === 2) return new Response("<Error><Code>SlowDown</Code></Error>", { status: 503 });
      const from = Number(/bytes=(\d+)-/.exec(range ?? "")?.[1] ?? 0);
      return new Response(head.subarray(from), { status: 206, headers: { "content-length": String(head.length - from) } });
    }) as typeof fetch;
    return { fetch: impl, calls };
  }

  it("is off without a data folder", async () => {
    const s = new RankStore({ dir: null });
    expect(s.enabled).toBe(false);
    expect(await s.lookup("acme.com")).toMatchObject({ state: "off" });
  });

  it("a lookup never downloads: no request at all until download() is called", async () => {
    const dir = tmp();
    const { fetch, calls } = ccServer();
    const store = new RankStore({ dir, fetch, sleep: async () => undefined });
    expect(await store.lookup("bbc.co.uk")).toEqual({ state: "missing" });
    expect(await store.status()).toEqual({ state: "missing" });
    const check = await checkSite("bbc.co.uk", { flags: { crux: false, commonCrawl: true, ranks: true }, cruxKey: null, rankStore: store });
    expect(check.rank).toBeNull();
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toEqual([]);
  });

  it("downloads when asked (resuming after a cut and a slow-down), indexes, deletes the download, answers and can be removed", async () => {
    const dir = tmp();
    const { fetch, calls } = ccServer();
    const store = new RankStore({ dir, fetch, sleep: async () => undefined });
    await store.download();
    const s = await store.status();
    expect(s).toMatchObject({ state: "ready", release: "cc-main-2026-sep-oct-nov", level: "domain", count: 399, tookSeconds: expect.any(Number) });
    expect(calls.find((c) => c.range)?.range).toBe("bytes=4000-");
    expect(existsSync(join(dir, "cc-main-2026-sep-oct-nov-domain-ranks.txt.gz"))).toBe(false);
    expect(await store.lookup("bbc.co.uk")).toMatchObject({ state: "ready", rank: { rank: 99, name: "bbc.co.uk" } });
    // A second store (another process) finds the index on disk, without fetching anything.
    const again = new RankStore({ dir, fetch: (async () => new Response("unused", { status: 500 })) as typeof fetch });
    expect(await again.lookup("googleapis.com")).toMatchObject({ state: "ready", rank: { rank: 1 } });
    // checkSite turns it into a row with its source, only with the ranks switch on.
    const check = await checkSite("www.googleapis.com", { flags: { crux: false, commonCrawl: true, ranks: true }, cruxKey: null, rankStore: again, now: () => 0 });
    expect(check.rank).toEqual({ ok: true, row: { source: "Common Crawl", release: "cc-main-2026-sep-oct-nov", level: "domain", rank: expect.objectContaining({ rank: 1 }), fetchedAt: "1970-01-01T00:00:00.000Z" } });
    expect((await checkSite("googleapis.com", { flags: { crux: false, commonCrawl: true, ranks: false }, cruxKey: null, rankStore: again })).rank).toBeNull();
    // Remove deletes the index; lookups go back to "missing".
    await again.remove();
    expect(await again.lookup("googleapis.com")).toEqual({ state: "missing" });
    expect(await new RankStore({ dir }).status()).toEqual({ state: "missing" });
  });

  it("refuses to remove while a download is under way", async () => {
    const store = new RankStore({ dir: tmp(), fetch: (async () => new Response("", { status: 503 })) as typeof fetch, sleep: () => new Promise(() => undefined) });
    void store.download();
    await new Promise((r) => setTimeout(r, 20));
    await expect(store.remove()).rejects.toThrow(/being prepared/);
  });
});
