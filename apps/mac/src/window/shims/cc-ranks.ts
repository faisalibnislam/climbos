// packages/seo/src/cc-ranks.ts for the background window (vite.config.ts maps it here): the
// names and pure helpers, and a rank store that reads the index the engine built (Admin ›
// Settings downloads and indexes it there) in place through the shell (`ranks.read`, stage 5
// step 4), so enrichment in this window gets the same ranks. Building, downloading and removing
// stay in the engine.
import { BUCKETS, INDEX_VERSION, RECORD, fingerprint, rankCandidates, reverseHost, type HostRank, type RankLevel, type RankLookup, type RankStatus } from "../../../../../packages/seo/src/cc-ranks-core";
import { invoke } from "@tauri-apps/api/core";

export * from "../../../../../packages/seo/src/cc-ranks-core";

export type RankStoreOptions = { dir: string | null; level?: RankLevel };

type IndexMeta = { version: number; release: string; level: RankLevel; count: number; indexBytes: number; builtAt: string };

const enc = new TextEncoder();
const td = new TextDecoder();

/** Bytes of a file under <data>/commoncrawl, or null when it isn't there. */
async function readPart(path: string, offset?: number, length?: number): Promise<Uint8Array | null> {
  const r = await invoke<{ base64: string } | null>("bg_shell", { command: "ranks.read", params: { path, ...(offset !== undefined ? { offset, length } : {}) } });
  if (!r) return null;
  const bin = atob(r.base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const readJson = async <T>(path: string): Promise<T | null> => {
  const b = await readPart(path).catch(() => null);
  if (!b) return null;
  try {
    return JSON.parse(td.decode(b)) as T;
  } catch {
    return null;
  }
};

class WindowRankIndex {
  constructor(
    readonly meta: IndexMeta,
    private readonly dir: string,
    private readonly offsets: Uint32Array,
  ) {}

  static async open(dir: string): Promise<WindowRankIndex | null> {
    const meta = await readJson<IndexMeta>(`${dir}/meta.json`);
    if (!meta || meta.version !== INDEX_VERSION) return null;
    const idx = await readPart(`${dir}/ranks.idx`).catch(() => null);
    if (!idx) return null;
    const offsets = new Uint32Array(idx.buffer.slice(idx.byteOffset, idx.byteOffset + idx.byteLength));
    return offsets.length === BUCKETS + 1 ? new WindowRankIndex(meta, dir, offsets) : null;
  }

  /** As RankIndex.rankOfReversed: one bucket read, then a binary search on (h2, rank) records. */
  async rankOfReversed(rev: string): Promise<number | null> {
    const [h1, h2] = fingerprint(enc.encode(rev));
    const b = h1 >>> 16;
    const start = this.offsets[b]!;
    const end = this.offsets[b + 1]!;
    if (end <= start) return null;
    const buf = await readPart(`${this.dir}/ranks.bin`, start * RECORD, (end - start) * RECORD);
    if (!buf) return null;
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let lo = 0;
    let hi = end - start - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const v = view.getUint32(mid * RECORD, true);
      if (v === h2) return view.getUint32(mid * RECORD + 4, true);
      if (v < h2) lo = mid + 1;
      else hi = mid - 1;
    }
    return null;
  }

  async lookup(site: string): Promise<HostRank | null> {
    for (const name of rankCandidates(site, this.meta.level)) {
      const rank = await this.rankOfReversed(reverseHost(name));
      if (rank !== null) {
        return { source: "Common Crawl", release: this.meta.release, level: this.meta.level, name, rank, of: this.meta.count, topPercent: Math.max(0.0001, Math.round((rank / this.meta.count) * 1_000_000) / 10_000) };
      }
    }
    return null;
  }
}

export class RankStore {
  readonly level: RankLevel;
  private index: { dir: string; idx: WindowRankIndex } | null = null;
  constructor(private readonly opts: RankStoreOptions = { dir: null }) {
    this.level = opts.level ?? "domain";
  }
  get enabled(): boolean {
    return !!this.opts.dir;
  }
  /** The current index (the pointer is read each time, so a new build by the engine is picked up). */
  private async current(): Promise<WindowRankIndex | null> {
    const pointer = await readJson<{ dir: string }>(`current-${this.level}.json`);
    if (!pointer) return (this.index = null);
    if (this.index?.dir !== pointer.dir) {
      const idx = await WindowRankIndex.open(pointer.dir);
      this.index = idx ? { dir: pointer.dir, idx } : null;
    }
    return this.index?.idx ?? null;
  }
  async status(): Promise<RankStatus> {
    const idx = this.enabled ? await this.current() : null;
    if (!idx) return { state: "missing" } as RankStatus;
    return { state: "ready", release: idx.meta.release, level: idx.meta.level, count: idx.meta.count, indexBytes: idx.meta.indexBytes, builtAt: idx.meta.builtAt } as RankStatus;
  }
  async lookup(site: string): Promise<RankLookup> {
    if (!this.enabled) return { state: "off", reason: "Common Crawl ranks need the Mac app (they're kept on this computer)." };
    const idx = await this.current().catch(() => null);
    if (!idx) return { state: "missing" };
    return { state: "ready", rank: await idx.lookup(site) };
  }
}

/** The folder is always <data>/commoncrawl here (the shell reads it); COMMONCRAWL_DIR elsewhere is the engine's. */
export const rankDirFromEnv = (env: Record<string, string | undefined> = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {}): string | null =>
  env.CLIMBOS_DATA_DIR?.trim() ? "commoncrawl" : null;
let shared: RankStore | null = null;
export const sharedRankStore = (env?: Record<string, string | undefined>): RankStore => {
  const dir = rankDirFromEnv(env);
  if (!shared || shared.enabled !== !!dir) shared = new RankStore({ dir });
  return shared;
};

const offHere = () => new Error("The rank file is built and read in the engine, not the background window.");
export async function buildRankIndex(): Promise<never> {
  throw offHere();
}
export class RankIndex {
  static async open(): Promise<never> {
    throw offHere();
  }
}
