// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
//
// A site's standing in the web's link graph, from Common Crawl's open web
// graph (https://commoncrawl.org/web-graphs): its harmonic centrality rank
// among every domain (or host) Common Crawl saw linked in its last three
// crawls. A low number means many well-linked sites link to it, directly or
// within a few hops; it is Common Crawl's own headline rank.
//
// Sizes (release cc-main-2026-sep-oct-nov, checked 2026-12-01):
//   domain ranks  2.5 GiB gzipped, 145.6 million domains
//   host ranks    4.6 GiB gzipped, 250.6 million hosts
//   host edges   10.4 GiB gzipped in 192 files (2.2 billion links), and the
//                transposed BVGraph 4.7 GiB plus 1.8 GiB of vertex names
// Inbound host counts and "who links to this site" need the edges or the
// transposed graph: tens of gigabytes to download and a full pass to index,
// which isn't sensible on a laptop. So climbOS uses the rank file only: it is
// downloaded once, when an Owner or Admin chooses to in Admin › Settings
// (never by a lookup, so teammates' Macs don't pull 2.5 GB unasked), turned
// into a small on-disk index (8 bytes a domain: about 1.2 GB for the domain
// level), and the download is deleted. Lookups read one 64k-way bucket
// (~18 KB) and binary-search it.
//
// Index layout in <dir>/<release>-<level>/:
//   ranks.bin   records of [48-bit fingerprint low 32 bits: u32, rank: u32],
//               sorted by fingerprint within each bucket
//   ranks.idx   65,537 u32 record offsets, one per bucket (top 16 bits)
//   meta.json   release, level, count, sizes, when built
// The fingerprint is two 32-bit hashes of the reversed host name as the file
// writes it ("com.example"); a false match for a domain that isn't in the
// graph is about one in two million lookups.

import { createReadStream, createWriteStream, existsSync, promises as fs, statSync } from "node:fs";
import { join } from "node:path";
import { Readable, Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { DEFAULT_USER_AGENT } from "./http";

export const WEBGRAPH_PAGE = "https://commoncrawl.org/web-graphs";
export const WEBGRAPH_DATA = "https://data.commoncrawl.org/projects/hyperlinkgraph";
/** Used when the web graph page can't be read. */
export const DEFAULT_WEBGRAPH_RELEASE = "cc-main-2026-sep-oct-nov";
export type RankLevel = "domain" | "host";

const BUCKETS = 65_536;
const PARTITIONS = 256;
const TEMP_RECORD = 12;
const RECORD = 8;
const INDEX_VERSION = 1;
/** A release is looked for at most once a week. */
const RELEASE_CHECK_MS = 7 * 24 * 3_600_000;

export type HostRank = {
  source: "Common Crawl";
  release: string;
  level: RankLevel;
  /** The name that matched (the registered domain for "shop.acme.com" at the domain level). */
  name: string;
  /** Harmonic centrality rank, 1 is the best linked. */
  rank: number;
  of: number;
  /** Share of all domains ranked above it, as a percentage (0.01 = the top 0.01%). */
  topPercent: number;
};

export type RankStatus =
  | { state: "ready"; release: string; level: RankLevel; count: number; indexBytes: number; builtAt: string; tookSeconds?: number }
  | { state: "downloading" | "building"; release: string; percent: number; detail: string; updatedAt: string; startedAt: string }
  | { state: "failed"; release: string; error: string; updatedAt: string }
  | { state: "missing" };

/** A lookup never downloads: until an Owner or Admin downloads the rank file (Admin › Settings), it's "missing". */
export type RankLookup = { state: "ready"; rank: HostRank | null } | { state: "missing" } | { state: "off"; reason: string };

// ---- names and hashing ----

/** "www.acme.com" -> "com.acme.www", the form the rank files use. */
export const reverseHost = (host: string) => host.split(".").reverse().join(".");

/** The names to try for a site, longest first: "shop.acme.co.uk" -> shop.acme.co.uk, acme.co.uk (domain) or the host and its www twin (host). */
export function rankCandidates(site: string, level: RankLevel): string[] {
  let host: string;
  try {
    host = new URL(/^https?:\/\//i.test(site.trim()) ? site.trim() : `https://${site.trim()}`).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return [];
  }
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) return [];
  if (level === "host") return host.startsWith("www.") ? [host, host.slice(4)] : [host, `www.${host}`];
  const labels = host.replace(/^www\./, "").split(".");
  const out: string[] = [];
  for (let i = 0; labels.length - i >= 2; i++) out.push(labels.slice(i).join("."));
  return out;
}

/** Two independent 32-bit hashes (FNV-1a and a murmur-mixed djb2) of a byte string. */
export function fingerprint(bytes: Uint8Array, start = 0, end = bytes.length): [number, number] {
  let a = 0x811c9dc5;
  let b = 5381;
  for (let i = start; i < end; i++) {
    const c = bytes[i]!;
    a = Math.imul(a ^ c, 0x01000193);
    b = (Math.imul(b, 33) ^ c) | 0;
  }
  b ^= b >>> 16;
  b = Math.imul(b, 0x85ebca6b);
  b ^= b >>> 13;
  b = Math.imul(b, 0xc2b2ae35);
  b ^= b >>> 16;
  return [a >>> 0, b >>> 0];
}

const enc = new TextEncoder();

// ---- building the index ----

export type BuildProgress = (p: { lines: number; bytesRead: number; totalBytes: number; stage: "reading" | "sorting"; partition?: number }) => void;

/**
 * Turns a rank file (gzipped, as published) into the index in `outDir`.
 * Streams: memory stays around 30 MB plus one partition (~7 MB) at a time.
 */
export async function buildRankIndex(
  source: { path: string } | { stream: NodeJS.ReadableStream; totalBytes?: number },
  outDir: string,
  meta: { release: string; level: RankLevel },
  onProgress?: BuildProgress,
): Promise<{ count: number; indexBytes: number }> {
  await fs.mkdir(outDir, { recursive: true });
  const tmp = join(outDir, "tmp");
  await fs.rm(tmp, { recursive: true, force: true });
  await fs.mkdir(tmp);
  const totalBytes = "path" in source ? statSync(source.path).size : (source.totalBytes ?? 0);
  const files = await Promise.all(Array.from({ length: PARTITIONS }, (_, i) => fs.open(join(tmp, `p${i}`), "w")));
  const BUF = 64 * 1024 - ((64 * 1024) % TEMP_RECORD);
  const bufs = Array.from({ length: PARTITIONS }, () => Buffer.allocUnsafe(BUF));
  const fill = new Uint32Array(PARTITIONS);
  const pendingWrites: Promise<unknown>[] = [];
  const flush = (p: number) => {
    if (!fill[p]) return;
    const out = Buffer.from(bufs[p]!.subarray(0, fill[p]));
    pendingWrites.push(files[p]!.write(out));
    fill[p] = 0;
  };
  let count = 0;
  let lines = 0;
  let bytesRead = 0;
  let carry: Buffer | null = null;

  const handleLine = (buf: Buffer, start: number, end: number) => {
    if (end <= start || buf[start] === 0x23 /* # header */) return;
    // hc_pos \t hc_val \t pr_pos \t pr_val \t host_rev [\t n_hosts]
    let i = start;
    let rank = 0;
    while (i < end && buf[i] !== 9) rank = rank * 10 + (buf[i++]! - 48);
    let tabs = 1;
    while (i < end && tabs < 4) if (buf[++i] === 9) tabs++;
    const hostStart = ++i;
    while (i < end && buf[i] !== 9 && buf[i] !== 13) i++;
    if (i <= hostStart || !rank) return;
    const [h1, h2] = fingerprint(buf, hostStart, i);
    const p = h1 >>> 24;
    const b = bufs[p]!;
    const o = fill[p]!;
    b.writeUInt32LE(h1, o);
    b.writeUInt32LE(h2, o + 4);
    b.writeUInt32LE(rank >>> 0, o + 8);
    fill[p] = o + TEMP_RECORD;
    if (fill[p]! >= BUF) flush(p);
    count++;
  };

  const raw = "path" in source ? createReadStream(source.path) : (source.stream as Readable);
  const counted = new Transform({
    transform(c: Buffer, _e, cb) {
      bytesRead += c.length;
      cb(null, c);
    },
  });
  let lastReport = 0;
  const sink = new Writable({
    write(chunk: Buffer, _e, cb) {
      let buf = chunk;
      if (carry) {
        buf = Buffer.concat([carry, chunk]);
        carry = null;
      }
      let s = 0;
      for (let nl = buf.indexOf(10, s); nl !== -1; nl = buf.indexOf(10, s)) {
        handleLine(buf, s, nl);
        lines++;
        s = nl + 1;
      }
      if (s < buf.length) carry = Buffer.from(buf.subarray(s));
      if (onProgress && lines - lastReport > 2_000_000) {
        lastReport = lines;
        onProgress({ lines, bytesRead, totalBytes, stage: "reading" });
      }
      // Keep the write queue short so memory stays flat.
      if (pendingWrites.length > 256) Promise.all(pendingWrites.splice(0)).then(() => cb(), cb);
      else cb();
    },
  });
  await pipeline(raw, counted, createGunzip(), sink);
  if (carry) handleLine(carry, 0, (carry as Buffer).length);
  for (let p = 0; p < PARTITIONS; p++) flush(p);
  await Promise.all(pendingWrites.splice(0));
  await Promise.all(files.map((f) => f.close()));

  // Sort each partition into the final file, counting records per bucket.
  const offsets = new Uint32Array(BUCKETS + 1);
  const binPath = join(outDir, "ranks.bin.tmp");
  const out = await fs.open(binPath, "w");
  let written = 0;
  for (let p = 0; p < PARTITIONS; p++) {
    onProgress?.({ lines, bytesRead, totalBytes, stage: "sorting", partition: p });
    const data = await fs.readFile(join(tmp, `p${p}`));
    const n = Math.floor(data.length / TEMP_RECORD);
    const keys = new Float64Array(n);
    const order = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      const h1 = data.readUInt32LE(i * TEMP_RECORD);
      keys[i] = ((h1 >>> 16) & 0xff) * 4294967296 + data.readUInt32LE(i * TEMP_RECORD + 4);
      order[i] = i;
    }
    order.sort((a, b) => keys[a]! - keys[b]!);
    const block = Buffer.allocUnsafe(n * RECORD);
    for (let j = 0; j < n; j++) {
      const i = order[j]!;
      const h1 = data.readUInt32LE(i * TEMP_RECORD);
      offsets[(h1 >>> 16) + 1]!++;
      block.writeUInt32LE(data.readUInt32LE(i * TEMP_RECORD + 4), j * RECORD);
      block.writeUInt32LE(data.readUInt32LE(i * TEMP_RECORD + 8), j * RECORD + 4);
    }
    await out.write(block);
    written += n;
    await fs.rm(join(tmp, `p${p}`));
  }
  await out.close();
  for (let b = 1; b <= BUCKETS; b++) offsets[b] = offsets[b]! + offsets[b - 1]!;
  if (offsets[BUCKETS] !== written) throw new Error("The rank index came out inconsistent; build it again.");
  await fs.writeFile(join(outDir, "ranks.idx"), Buffer.from(offsets.buffer));
  await fs.rename(binPath, join(outDir, "ranks.bin"));
  await fs.rm(tmp, { recursive: true, force: true });
  const indexBytes = written * RECORD + offsets.byteLength;
  await fs.writeFile(
    join(outDir, "meta.json"),
    JSON.stringify({ version: INDEX_VERSION, release: meta.release, level: meta.level, count: written, sourceBytes: totalBytes, indexBytes, builtAt: new Date().toISOString() }, null, 2),
  );
  return { count: written, indexBytes };
}

// ---- reading the index ----

export type IndexMeta = { version: number; release: string; level: RankLevel; count: number; sourceBytes: number; indexBytes: number; builtAt: string };

export class RankIndex {
  private constructor(
    readonly meta: IndexMeta,
    private readonly offsets: Uint32Array,
    private readonly file: fs.FileHandle,
  ) {}

  static async open(dir: string): Promise<RankIndex | null> {
    try {
      const meta = JSON.parse(await fs.readFile(join(dir, "meta.json"), "utf8")) as IndexMeta;
      if (meta.version !== INDEX_VERSION) return null;
      const idx = await fs.readFile(join(dir, "ranks.idx"));
      const offsets = new Uint32Array(idx.buffer.slice(idx.byteOffset, idx.byteOffset + idx.byteLength));
      if (offsets.length !== BUCKETS + 1) return null;
      return new RankIndex(meta, offsets, await fs.open(join(dir, "ranks.bin"), "r"));
    } catch {
      return null;
    }
  }

  /** The rank of one name as the file writes it reversed ("com.acme"), or null. */
  async rankOfReversed(rev: string): Promise<number | null> {
    const [h1, h2] = fingerprint(enc.encode(rev));
    const b = h1 >>> 16;
    const start = this.offsets[b]!;
    const end = this.offsets[b + 1]!;
    if (end <= start) return null;
    const buf = Buffer.allocUnsafe((end - start) * RECORD);
    await this.file.read(buf, 0, buf.length, start * RECORD);
    let lo = 0;
    let hi = end - start - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const v = buf.readUInt32LE(mid * RECORD);
      if (v === h2) return buf.readUInt32LE(mid * RECORD + 4);
      if (v < h2) lo = mid + 1;
      else hi = mid - 1;
    }
    return null;
  }

  /** A site's rank: the longest of its candidate names that's in the graph. */
  async lookup(site: string): Promise<HostRank | null> {
    for (const name of rankCandidates(site, this.meta.level)) {
      const rank = await this.rankOfReversed(reverseHost(name));
      if (rank !== null) {
        return { source: "Common Crawl", release: this.meta.release, level: this.meta.level, name, rank, of: this.meta.count, topPercent: Math.max(0.0001, Math.round((rank / this.meta.count) * 1_000_000) / 10_000) };
      }
    }
    return null;
  }

  close() {
    return this.file.close();
  }
}

// ---- finding the newest release ----

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** The newest release named in the web graph page's HTML ("cc-main-2026-sep-oct-nov"). */
export function newestRelease(html: string): string | null {
  const found = [...new Set(html.match(/cc-main-\d{4}-[a-z]{3}-[a-z]{3}-[a-z]{3}/g) ?? [])];
  const order = (r: string) => {
    const [, , y, , , last] = r.split("-");
    const m = MONTHS.indexOf(last ?? "");
    return Number(y) * 12 + (m < 0 ? 0 : m);
  };
  return found.sort((a, b) => order(b) - order(a))[0] ?? null;
}

export function rankFileUrl(release: string, level: RankLevel): string {
  return `${WEBGRAPH_DATA}/${release}/${level}/${release}-${level}-ranks.txt.gz`;
}

// ---- the store: download once, on demand ----

export type RankStoreOptions = {
  /** Where the index lives (the Mac app's data folder); without one the feature is off. */
  dir: string | null;
  level?: RankLevel;
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Override the release (tests); else the newest on the web graph page. */
  release?: string;
};

/**
 * The rank file on this computer: lookup() answers from the index when it's
 * there and says "missing" otherwise; download() and remove() are the Admin
 * control's (one download at a time across processes, by a lock file, with
 * progress in a status file).
 */
export class RankStore {
  private index: RankIndex | null = null;
  private preparing: Promise<void> | null = null;
  readonly level: RankLevel;

  constructor(private readonly opts: RankStoreOptions) {
    this.level = opts.level ?? "domain";
  }

  get enabled() {
    return !!this.opts.dir;
  }

  private get dir() {
    return this.opts.dir!;
  }

  private async currentIndex(): Promise<RankIndex | null> {
    if (this.index) return this.index;
    const pointer = await readJson<{ dir: string }>(join(this.dir, `current-${this.level}.json`));
    if (!pointer) return null;
    this.index = await RankIndex.open(join(this.dir, pointer.dir));
    return this.index;
  }

  async status(): Promise<RankStatus> {
    if (!this.enabled) return { state: "missing" };
    const idx = await this.currentIndex();
    const live = await readJson<RankStatus>(join(this.dir, `status-${this.level}.json`));
    if (live && (live.state === "downloading" || live.state === "building") && Date.now() - Date.parse(live.updatedAt) < 10 * 60_000) return live;
    if (idx) {
      const took = live?.state === "ready" && live.release === idx.meta.release ? live.tookSeconds : undefined;
      return { state: "ready", release: idx.meta.release, level: idx.meta.level, count: idx.meta.count, indexBytes: idx.meta.indexBytes, builtAt: idx.meta.builtAt, ...(took !== undefined ? { tookSeconds: took } : {}) };
    }
    if (live?.state === "failed") return live;
    return { state: "missing" };
  }

  /** The site's rank from the index on this computer. Never downloads anything: without the index it's "missing". */
  async lookup(site: string): Promise<RankLookup> {
    if (!this.enabled) return { state: "off", reason: "Common Crawl ranks need the Mac app (they're kept on this computer)." };
    const idx = await this.currentIndex();
    if (!idx) return { state: "missing" };
    return { state: "ready", rank: await idx.lookup(site) };
  }

  /**
   * Downloads the newest release's rank file and indexes it (an Owner or
   * Admin's explicit choice in Admin › Settings: 2.5 GB down, about 1.2 GB
   * kept). Resolves when it's done, or at once when another process is on it.
   */
  download(): Promise<void> {
    return this.ensure();
  }

  /** Deletes the index and any partial download. Refused while a download or indexing is under way. */
  async remove(): Promise<void> {
    if (!this.enabled) return;
    const lock = join(this.dir, `build-${this.level}.lock`);
    if (this.preparing || (existsSync(lock) && Date.now() - statSync(lock).mtimeMs < 10 * 60_000)) throw new Error("The rank file is being prepared; remove it once that's done.");
    const old = this.index;
    this.index = null;
    await old?.close().catch(() => undefined);
    let names: string[] = [];
    try {
      names = await fs.readdir(this.dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (name === "release-check.json" || name.includes(`-${this.level}`)) await fs.rm(join(this.dir, name), { recursive: true, force: true });
    }
  }

  /** Makes sure the newest release's index is here; resolves when it is (or another process is building it). */
  private ensure(): Promise<void> {
    if (!this.enabled) return Promise.resolve();
    this.preparing ??= this.prepare().finally(() => {
      this.preparing = null;
    });
    return this.preparing;
  }

  private async writeStatus(s: RankStatus) {
    await fs.writeFile(join(this.dir, `status-${this.level}.json`), JSON.stringify(s)).catch(() => undefined);
  }

  private async prepare(): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
    const now = this.opts.now ?? Date.now;
    const idx = await this.currentIndex();
    const checked = await readJson<{ at: number; release: string }>(join(this.dir, `release-check.json`));
    if (idx && checked && now() - checked.at < RELEASE_CHECK_MS) return;
    const release = this.opts.release ?? (await this.findRelease());
    await fs.writeFile(join(this.dir, `release-check.json`), JSON.stringify({ at: now(), release }));
    if (idx?.meta.release === release) return;

    const lock = join(this.dir, `build-${this.level}.lock`);
    if (!(await takeLock(lock))) return; // another process is on it
    const started = Date.now();
    const startedAt = new Date(started).toISOString();
    try {
      const gz = join(this.dir, `${release}-${this.level}-ranks.txt.gz`);
      if (!existsSync(gz)) await this.fetchFile(rankFileUrl(release, this.level), gz, release, lock, startedAt);
      const out = `${release}-${this.level}`;
      await this.writeStatus({ state: "building", release, percent: 0, detail: "Indexing the rank file", updatedAt: new Date().toISOString(), startedAt });
      let lastTouch = 0;
      await buildRankIndex({ path: gz }, join(this.dir, out), { release, level: this.level }, (p) => {
        const percent = p.stage === "reading" ? (p.totalBytes ? (p.bytesRead / p.totalBytes) * 80 : 40) : 80 + ((p.partition ?? 0) / PARTITIONS) * 20;
        if (Date.now() - lastTouch < 2_000) return;
        lastTouch = Date.now();
        void touch(lock);
        void this.writeStatus({
          state: "building",
          release,
          percent: Math.round(percent),
          detail: p.stage === "reading" ? `Indexing the rank file: ${(p.lines / 1e6).toFixed(0)} million names read` : "Sorting the index",
          updatedAt: new Date().toISOString(),
          startedAt,
        });
      });
      await fs.writeFile(join(this.dir, `current-${this.level}.json`), JSON.stringify({ dir: out }));
      // The download isn't needed once indexed; an older release's index goes too.
      await fs.rm(gz, { force: true });
      const old = this.index;
      this.index = null;
      await old?.close().catch(() => undefined);
      if (old && old.meta.release !== release) await fs.rm(join(this.dir, `${old.meta.release}-${this.level}`), { recursive: true, force: true });
      const fresh = await this.currentIndex();
      if (fresh) await this.writeStatus({ state: "ready", release, level: this.level, count: fresh.meta.count, indexBytes: fresh.meta.indexBytes, builtAt: fresh.meta.builtAt, tookSeconds: Math.round((Date.now() - started) / 1000) });
    } catch (e) {
      await this.writeStatus({ state: "failed", release, error: e instanceof Error ? e.message.slice(0, 200) : "failed", updatedAt: new Date().toISOString() });
      throw e;
    } finally {
      await fs.rm(lock, { force: true });
    }
  }

  private async findRelease(): Promise<string> {
    try {
      const res = await (this.opts.fetch ?? fetch)(WEBGRAPH_PAGE, { headers: { "user-agent": DEFAULT_USER_AGENT }, signal: AbortSignal.timeout(15_000) });
      if (res.ok) return newestRelease(await res.text()) ?? DEFAULT_WEBGRAPH_RELEASE;
    } catch {
      // The page is down: the release climbOS knows.
    }
    return DEFAULT_WEBGRAPH_RELEASE;
  }

  /** Downloads to <file>.part, resuming where it stopped; Common Crawl's "slow down" answers are waited out. */
  private async fetchFile(url: string, file: string, release: string, lock: string, startedAt: string): Promise<void> {
    const part = `${file}.part`;
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    let total = 0;
    for (let attempt = 0; attempt < 12; attempt++) {
      const have = existsSync(part) ? statSync(part).size : 0;
      if (total && have >= total) break;
      let res: Response;
      try {
        res = await (this.opts.fetch ?? fetch)(url, { headers: { "user-agent": DEFAULT_USER_AGENT, ...(have ? { range: `bytes=${have}-` } : {}) } });
      } catch {
        await sleep(Math.min(60_000, 2_000 * 2 ** attempt));
        continue;
      }
      if (res.status === 503 || res.status === 429 || res.status >= 500) {
        await res.body?.cancel().catch(() => undefined);
        await sleep(Math.min(60_000, 2_000 * 2 ** attempt));
        continue;
      }
      if (res.status === 416) break; // already complete
      if (res.status !== 200 && res.status !== 206) throw new Error(`Common Crawl answered ${res.status} for the rank file.`);
      const resumed = res.status === 206;
      const length = Number(res.headers.get("content-length") ?? 0);
      total = resumed ? have + length : length;
      if (!res.body) throw new Error("Common Crawl sent no rank file.");
      let got = resumed ? have : 0;
      let lastTouch = 0;
      const counter = new Transform({
        transform: (chunk: Buffer, _enc, cb) => {
          got += chunk.length;
          if (Date.now() - lastTouch > 2_000) {
            lastTouch = Date.now();
            void touch(lock);
            void this.writeStatus({
              state: "downloading",
              release,
              percent: total ? Math.round((got / total) * 100) : 0,
              detail: `Downloading Common Crawl's rank file: ${(got / 2 ** 30).toFixed(2)} of ${(total / 2 ** 30).toFixed(1)} GB`,
              updatedAt: new Date().toISOString(),
              startedAt,
            });
          }
          cb(null, chunk);
        },
      });
      try {
        await pipeline(Readable.fromWeb(res.body as never), counter, createWriteStream(part, { flags: resumed ? "a" : "w" }));
      } catch {
        await sleep(Math.min(60_000, 2_000 * 2 ** attempt));
        continue;
      }
      if (!total || statSync(part).size >= total) break;
    }
    if (!existsSync(part) || (total && statSync(part).size < total)) throw new Error("The rank file download didn't finish.");
    await fs.rename(part, file);
  }
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(path, "utf8")) as T;
  } catch {
    return null;
  }
}

/** Takes the lock file, or reports that a live process holds it (stale after 10 quiet minutes). */
async function takeLock(path: string): Promise<boolean> {
  try {
    await fs.writeFile(path, String(process.pid), { flag: "wx" });
    return true;
  } catch {
    try {
      if (Date.now() - statSync(path).mtimeMs > 10 * 60_000) {
        await fs.rm(path, { force: true });
        await fs.writeFile(path, String(process.pid), { flag: "wx" });
        return true;
      }
    } catch {
      // Lost the race to another process.
    }
    return false;
  }
}

async function touch(path: string) {
  const t = new Date();
  await fs.utimes(path, t, t).catch(() => undefined);
}

/** The folder for the rank index: COMMONCRAWL_DIR, else <CLIMBOS_DATA_DIR>/commoncrawl (the Mac app), else none. */
export function rankDirFromEnv(env: Record<string, string | undefined> = process.env): string | null {
  const dir = env.COMMONCRAWL_DIR?.trim() || (env.CLIMBOS_DATA_DIR?.trim() ? join(env.CLIMBOS_DATA_DIR.trim(), "commoncrawl") : "");
  return dir || null;
}

let shared: RankStore | null = null;
/** One store per process (its index file stays open). */
export function sharedRankStore(env: Record<string, string | undefined> = process.env): RankStore {
  const dir = rankDirFromEnv(env);
  if (!shared || (shared as unknown as { opts: RankStoreOptions }).opts.dir !== dir) shared = new RankStore({ dir });
  return shared;
}
