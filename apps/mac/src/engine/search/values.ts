import { join } from "node:path";
import { INDUSTRIES } from "@climbos/leads/clean";
import { labelledTitles } from "@climbos/leads/models";
import type { Nearest, NearestValue, ValueKind } from "@climbos/leads/search";
import { quantize, toBase64, TOPIC_DIMS } from "@climbos/leads/topics";
import type { ShellClient } from "../shell";

// Value-vector stores for smart search (docs/intelligence-reference.md "Search"):
// e5 vectors of *distinct values* in one mapped file per kind under
// <data>/search/values/<kind>/ (src-tauri/src/models/values.rs), never one per
// Directory person. Titles come from the Directory, the workspace's contacts
// and the ~4,600 labelled titles; industries are the standard list. Values are
// embedded as e5 "query:" text (symmetric matching, as the title step does),
// int8 like the topic groups, a few dozen at a time in the background.
//
// Shared with the Directory's AI clean-up (directory/ai-clean/job.ts): same model
// (e5-small), same text ("query: <value>", trimmed), same int8 scale (x127). The
// clean-up hands the title vectors it works out to addEmbedded(), so a title is
// embedded once for both.

/** Embeds texts with e5 (unit vectors); null when the model isn't installed or the step is off. */
export type Embed = (texts: string[]) => Promise<number[][] | null>;

export class ValueVectors {
  constructor(private opts: { shell: ShellClient; dataDir: string; embed: Embed; log?: (m: string) => void }) {}

  dir(kind: ValueKind): string {
    return join(this.opts.dataDir, "search", "values", kind);
  }

  /** The nearest stored values of each query, best first, at least `floor` similar. */
  nearest: Nearest = async (kind, queries, { k, floor }) => {
    const texts = queries.map((q) => `query: ${q.trim().slice(0, 200)}`);
    const vectors = await this.opts.embed(texts);
    if (!vectors) return queries.map(() => []);
    const bytes = new Int8Array(vectors.length * TOPIC_DIMS);
    vectors.forEach((v, i) => bytes.set(quantize(v), i * TOPIC_DIMS));
    const r = await this.opts.shell.request<{ hits: { value: string; score: number }[][] }>(
      "models.values_search",
      { dir: this.dir(kind), dims: TOPIC_DIMS, queries: toBase64(new Uint8Array(bytes.buffer)), k, floor },
      10_000,
    );
    return r.hits.map((h) => h.map((x): NearestValue => ({ value: x.value, score: x.score })));
  };

  /** Adds the values not stored yet; returns how many were embedded. */
  async add(kind: ValueKind, values: string[], batch = 64, pause = () => Promise.resolve()): Promise<number> {
    const clean = [...new Set(values.map((v) => v.replace(/\s+/g, " ").trim()).filter((v) => v && v.length <= 300))];
    let added = 0;
    for (let i = 0; i < clean.length; i += 2_000) {
      const page = clean.slice(i, i + 2_000);
      const has = (await this.opts.shell.request<{ has: boolean[] }>("models.values_has", { dir: this.dir(kind), dims: TOPIC_DIMS, values: page }, 60_000)).has;
      const missing = page.filter((_, j) => !has[j]);
      for (let j = 0; j < missing.length; j += batch) {
        const part = missing.slice(j, j + batch);
        const vectors = await this.opts.embed(part.map((v) => `query: ${v}`));
        if (!vectors) return added;
        const bytes = new Int8Array(part.length * TOPIC_DIMS);
        vectors.forEach((v, n) => bytes.set(quantize(v), n * TOPIC_DIMS));
        await this.opts.shell.request("models.values_append", { dir: this.dir(kind), dims: TOPIC_DIMS, values: part, vectors: toBase64(new Uint8Array(bytes.buffer)) }, 60_000);
        added += part.length;
        await pause();
      }
    }
    return added;
  }

  /**
   * Adds values someone else already embedded the same way (e5-small, "query: <value>", unit vectors): the Directory's
   * AI clean-up shares the title vectors it works out, so this store doesn't embed them again. Values already stored,
   * or not written as this store keeps them (trimmed, single spaces, 300 characters at most), are left out.
   */
  async addEmbedded(kind: ValueKind, values: string[], vectors: number[][]): Promise<number> {
    const pairs = values.map((v, i) => ({ v, x: vectors[i] })).filter((p) => p.x && p.v === p.v.replace(/\s+/g, " ").trim() && p.v.length > 0 && p.v.length <= 300);
    const seen = new Set<string>();
    const unique = pairs.filter((p) => !seen.has(p.v) && seen.add(p.v));
    if (!unique.length) return 0;
    const has = (await this.opts.shell.request<{ has: boolean[] }>("models.values_has", { dir: this.dir(kind), dims: TOPIC_DIMS, values: unique.map((p) => p.v) }, 60_000)).has;
    const missing = unique.filter((_, j) => !has[j]);
    if (!missing.length) return 0;
    const bytes = new Int8Array(missing.length * TOPIC_DIMS);
    missing.forEach((p, n) => bytes.set(quantize(p.x!), n * TOPIC_DIMS));
    await this.opts.shell.request("models.values_append", { dir: this.dir(kind), dims: TOPIC_DIMS, values: missing.map((p) => p.v), vectors: toBase64(new Uint8Array(bytes.buffer)) }, 60_000);
    return missing.length;
  }

  /** Lets the shell drop its open stores (the hashes of every value it keeps while values are added). */
  async close(): Promise<void> {
    await this.opts.shell.request("models.values_close", {}, 10_000).catch(() => {});
  }

  async stats(kind: ValueKind): Promise<{ count: number; bytes: number }> {
    return this.opts.shell.request<{ count: number; bytes: number }>("models.values_stats", { dir: this.dir(kind), dims: TOPIC_DIMS }, 30_000);
  }
}

/** Where distinct values come from (the Directory's titles are read in pages, never all at once). */
export type ValueSources = {
  /** Distinct job titles in pages of up to `limit`, most common first; `after` is the last page's cursor. */
  titles?: (after: number, limit: number) => Promise<{ values: string[]; next: number | null }>;
  /** The workspace data's distinct titles (contacts.role) and anything else small. */
  small?: () => Promise<Partial<Record<ValueKind, string[]>>>;
  /** Changes when the Directory's titles change (its search table version): a full pass runs again. */
  version?: () => string;
};

/**
 * Fills the stores in the background: the standard industries and labelled
 * titles once, then the Directory's distinct titles and the workspaces' small
 * lists, again when they change. A batch at a time with a pause as long as the
 * batch took (about half of a few cores at most), and not at all while the
 * models are paused (battery, memory pressure) or the step is off.
 */
export class ValueIndexer {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private stopped = false;
  private doneVersion: string | null = null;
  lastPass: { at: number; added: number; ms: number; error?: string } | null = null;

  constructor(
    private vv: ValueVectors,
    private sources: ValueSources,
    private opts: { canRun: () => Promise<boolean>; everyMs?: number; log?: (m: string) => void },
  ) {}

  start(delayMs = 60_000) {
    this.stopped = false;
    this.schedule(delayMs);
  }
  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  private schedule(ms: number) {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.pass(), ms);
    this.timer.unref?.();
  }

  /** One pass; true when everything known is stored. */
  async pass(): Promise<boolean> {
    if (this.running) return false;
    this.running = true;
    const t0 = Date.now();
    let added = 0;
    try {
      if (!(await this.opts.canRun())) return false;
      // Half duty: wait as long as the last batch took.
      let last = Date.now();
      const pause = async () => {
        const took = Date.now() - last;
        await new Promise((r) => setTimeout(r, Math.min(2_000, Math.max(20, took))));
        if (!(await this.opts.canRun())) throw new Paused();
        last = Date.now();
      };
      added += await this.vv.add("industry", INDUSTRIES.map((i) => i.name), 64, pause);
      added += await this.vv.add("title", labelledTitles().map((t) => t.title), 64, pause);
      const small = (await this.sources.small?.()) ?? {};
      for (const [kind, values] of Object.entries(small) as [ValueKind, string[]][]) added += await this.vv.add(kind, values, 64, pause);
      const version = this.sources.version?.() ?? "";
      if (this.sources.titles && version !== this.doneVersion) {
        let after = 0;
        for (;;) {
          const page = await this.sources.titles(after, 5_000);
          added += await this.vv.add("title", page.values, 64, pause);
          if (page.next === null) break;
          after = page.next;
        }
        this.doneVersion = version;
      }
      this.lastPass = { at: Date.now(), added, ms: Date.now() - t0 };
      if (added) this.opts.log?.(`stored ${added} new values in ${Date.now() - t0} ms`);
      return true;
    } catch (e) {
      if (!(e instanceof Paused)) {
        this.lastPass = { at: Date.now(), added, ms: Date.now() - t0, error: e instanceof Error ? e.message : String(e) };
        this.opts.log?.(`value indexing stopped: ${this.lastPass.error}`);
      }
      return false;
    } finally {
      // The shell keeps every stored value's hash while adding (about 260 MB at 2M titles): let them go between passes.
      await this.vv.close();
      this.running = false;
      this.schedule(this.opts.everyMs ?? 15 * 60_000);
    }
  }
}

class Paused extends Error {}
