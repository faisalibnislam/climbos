// Time and memory for topic groups at 10,000 and 50,000 companies
// (docs/mac-architecture-plan.md stage 2c item 12, "Performance is part of done").
//
// The companies are SYNTHETIC, made for this measurement only: each copies the
// site text of one of the quality gate's 201 real companies, and its vector is
// that company's real e5 vector with noise added (cosine ~0.9 to it), so the
// groups have a realistic shape. Never shown to anyone or stored outside a
// throwaway in-memory database.
//
// Measures, on a throwaway PGlite database (as the engine runs it):
//   - e5 throughput through the climbos-models CLI (real texts), and its memory;
//   - the shell's exact neighbour search (models.knn) alone, and the TypeScript one at 10k;
//   - the whole job (refreshTopics: writing vectors, centring, neighbours,
//     linkage, naming, saving groups) with the embedding answered from the
//     prepared vectors, its peak memory, and an incremental run with 100 new companies;
//   - a similar-companies query (cold and warm) and look-alikes with rescoring.
//
//   node packages/leads/quality/run-topics-perf.mjs [--sizes 10000,50000] [--bin <climbos-models>]

import { spawn } from "node:child_process";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { gunzipSync } from "node:zlib";
import { extractPage } from "../src/extract";
import { companyTopicText, knnExact, quantize, TOPIC_DIMS, topicQuery, toBase64, fromBase64, type Knn } from "../src/topics";
import { siteTopicText } from "../src/topics/site-text";
import { modelFile } from "./cli-models";

const HERE = new URL(".", import.meta.url).pathname;
const REPO = resolve(HERE, "../../..");
const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1]! : fallback;
};
const SIZES = arg("sizes", "10000,50000").split(",").map(Number);
const MODELS = arg("models", join(homedir(), ".climbos-worktrees/stage2b-models/models"));
const BIN = arg("bin", join(REPO, "apps/mac/src-tauri/target/release/climbos-models"));
const OUT = arg("out", join(HERE, "results-topics-perf.json"));
const MB = (b: number) => Math.round(b / 1048576);

/** The CLI, plus a sampler of its resident memory. */
function cli() {
  const child = spawn(BIN, [], { stdio: ["pipe", "pipe", "pipe"] });
  child.stderr.on("data", () => undefined);
  const pending = new Map<number, (v: { result?: unknown; error?: string }) => void>();
  let next = 1;
  createInterface({ input: child.stdout }).on("line", (line) => {
    const msg = JSON.parse(line) as { id?: number; result?: unknown; error?: string };
    if (typeof msg.id === "number") pending.get(msg.id)?.(msg), pending.delete(msg.id);
  });
  let peak = 0;
  const rss = () => {
    try {
      return Number(execFileSync("ps", ["-o", "rss=", "-p", String(child.pid)]).toString().trim()) * 1024;
    } catch {
      return 0;
    }
  };
  const timer = setInterval(() => (peak = Math.max(peak, rss())), 200);
  return {
    ask: <T>(command: string, params: unknown) =>
      new Promise<T>((res, rej) => {
        const id = next++;
        pending.set(id, (m) => (m.error ? rej(new Error(m.error)) : res(m.result as T)));
        child.stdin.write(`${JSON.stringify({ id, command, params })}\n`);
      }),
    peak: () => Math.max(peak, rss()),
    resetPeak: () => (peak = rss()),
    close: () => {
      clearInterval(timer);
      child.stdin.end();
    },
  };
}

function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 2 ** 32);
}
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());

function realCompanies(): { name: string; text: string }[] {
  const root = join(HERE, "companies");
  return readdirSync(root)
    .sort()
    .map((slug) => {
      const truth = JSON.parse(readFileSync(join(root, slug, "truth.json"), "utf8")) as { name: string };
      const index = JSON.parse(readFileSync(join(root, slug, "pages.json"), "utf8")) as { finalUrl: string; file: string; kind: string }[];
      const wanted = index.filter((p) => p.kind === "home" || p.kind === "about");
      const pages = (wanted.length ? wanted : index.slice(0, 1)).map((p) => ({ url: p.finalUrl, kind: p.kind, html: gunzipSync(readFileSync(join(root, slug, "pages", p.file))).toString("utf8") }));
      const home = pages.find((p) => p.kind === "home") ?? pages[0]!;
      const f = extractPage(home.html, home.url, null);
      return { name: truth.name, text: siteTopicText({ title: f.title, description: f.description, pages }) ?? "" };
    })
    .filter((c) => companyTopicText({ siteText: c.text }));
}

/** Samples this process's resident memory and JavaScript heap every 50 ms; peaks since the last reset. */
function selfMemory() {
  let peak = process.memoryUsage().rss;
  let heap = process.memoryUsage().heapUsed + process.memoryUsage().arrayBuffers;
  const sample = () => {
    const m = process.memoryUsage();
    peak = Math.max(peak, m.rss);
    heap = Math.max(heap, m.heapUsed + m.arrayBuffers);
  };
  const t = setInterval(sample, 50);
  return {
    peak: () => (sample(), peak),
    heap: () => (sample(), heap),
    reset: () => {
      const m = process.memoryUsage();
      peak = m.rss;
      heap = m.heapUsed + m.arrayBuffers;
    },
    stop: () => clearInterval(t),
  };
}

async function main() {
  const report: Record<string, unknown> = { at: new Date().toISOString(), machine: execFileSync("sysctl", ["-n", "machdep.cpu.brand_string"]).toString().trim(), load: execFileSync("sysctl", ["-n", "vm.loadavg"]).toString().trim() };
  const real = realCompanies();
  const c = cli();
  const e5 = { onnx: modelFile(MODELS, "e5-small", "model.onnx"), tokenizer: modelFile(MODELS, "e5-small", "tokenizer.json") };
  // e5: real texts, five rounds of the 201, 64 at a time as the job sends them.
  const texts = Array.from({ length: 5 }, () => real.map((x) => topicQuery(companyTopicText({ siteText: x.text })!))).flat();
  c.resetPeak();
  let t0 = performance.now();
  const realVectors: number[][] = [];
  for (let i = 0; i < texts.length; i += 64) {
    const r = await c.ask<{ vectors: number[][] }>("models.embed", { ...e5, texts: texts.slice(i, i + 64), maxTokens: 256 });
    if (i < real.length) realVectors.push(...r.vectors);
  }
  const embedMs = performance.now() - t0;
  const perSecond = texts.length / (embedMs / 1000);
  report.embed = {
    texts: texts.length,
    perSecond: Math.round(perSecond),
    cliPeakMb: MB(c.peak()),
    estimatedMinutes: Object.fromEntries(SIZES.map((n) => [n, Math.round((n / perSecond / 60) * 10) / 10])),
  };
  console.log("embed", report.embed);
  await c.ask("models.unload", {});

  const sizes: Record<string, unknown>[] = [];
  for (const n of SIZES) {
    const r = rng(n);
    // Synthetic vectors: a real company's vector plus noise (cosine ~0.9 to it).
    const data = new Int8Array(n * TOPIC_DIMS);
    const src = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      const s = Math.floor(r() * real.length);
      src[i] = s;
      const base = realVectors[s]!;
      const v = base.map((x) => x + 0.025 * gauss(r));
      const norm = Math.hypot(...v);
      data.set(quantize(v.map((x) => x / norm)), i * TOPIC_DIMS);
    }
    const row: Record<string, unknown> = { companies: n };
    // The shell's search alone, and TypeScript's at 10k.
    c.resetPeak();
    t0 = performance.now();
    const k = await c.ask<{ neighbours: string; scores: string; k: number; ms: number }>("models.knn", { vectors: toBase64(new Uint8Array(data.buffer)), dims: TOPIC_DIMS, k: 15 });
    row.knnRustMs = Math.round(performance.now() - t0);
    row.knnRustInsideMs = k.ms;
    row.knnRustPeakMb = MB(c.peak());
    if (n <= 10000) {
      t0 = performance.now();
      knnExact(data, TOPIC_DIMS, 15);
      row.knnTypeScriptMs = Math.round(performance.now() - t0);
    }

    // The whole job on a throwaway database with n synthetic companies.
    const { refreshTopics, refreshLookalikes } = await import("../../../apps/worker/src/tasks/topics");
    const { createDatabase } = await import("../../../apps/worker/src/db");
    const { topicsRpc } = await import("../../../apps/mac/src/engine/topics-rpc");
    const { wrapLocalPg } = await import("../../../apps/mac/src/engine/local-supabase/pg-core");
    const { as, createUser, freshDatabase } = await import("../../../tests/db");
    const db = await freshDatabase();
    const user = await createUser(db, "perf-synthetic@example.test");
    const ws = await as(db, { userId: user }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Perf synthetic', 'perf-synthetic') as id")).rows[0]!.id);
    t0 = performance.now();
    // Text -> its row's int8 vector (a view, so the harness itself holds no extra copy).
    const textOf = new Map<string, Int8Array>();
    for (let i = 0; i < n; i += 2000) {
      const batch = [];
      for (let j = i; j < Math.min(n, i + 2000); j++) {
        const text = `${real[src[j]!]!.text} (synthetic ${j})`;
        batch.push({ name: `Synthetic perf company ${j}`, e: { site_text: { source: "website", value: text } } });
        textOf.set(topicQuery(companyTopicText({ siteText: text })!), data.subarray(j * TOPIC_DIMS, (j + 1) * TOPIC_DIMS));
      }
      await db.query("insert into public.companies (workspace_id, name, enrichment) select $1, x.name, x.e from jsonb_to_recordset($2::jsonb) as x(name text, e jsonb)", [ws, JSON.stringify(batch)]);
    }
    row.seedMs = Math.round(performance.now() - t0);
    const wdb = createDatabase((fn) => db.transaction((tx) => fn(tx as never)));
    const knn = async (d: Int8Array, dims: number, kk: number): Promise<Knn> => {
      const res = await c.ask<{ neighbours: string; scores: string; k: number }>("models.knn", { vectors: toBase64(new Uint8Array(d.buffer, d.byteOffset, d.byteLength)), dims, k: kk });
      return { k: res.k, idx: new Uint32Array(fromBase64(res.neighbours).slice().buffer), score: new Float32Array(fromBase64(res.scores).slice().buffer) };
    };
    const vec = (t: string) => {
      const v = textOf.get(t);
      return v ? Array.from(v, (x) => x / 127) : new Array(TOPIC_DIMS).fill(0).map((_, d) => (d === 0 ? 1 : 0));
    };
    const deps = { db: wdb, embed: async (ts: string[]) => ts.map(vec), knn };
    const ctx = { log: { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined, child: () => ctx.log } as never, attempts: 1, maxAttempts: 1 };
    (globalThis as { gc?: () => void }).gc?.();
    const mem = selfMemory();
    const before = process.memoryUsage();
    row.rssBeforeJobMb = MB(before.rss);
    row.jsBeforeJobMb = MB(before.heapUsed + before.arrayBuffers);
    t0 = performance.now();
    const first = await refreshTopics(deps as never, ws, ctx, { budgetMs: 3_600_000 });
    row.firstRunMs = Math.round(performance.now() - t0);
    row.firstRunSteps = first.ms;
    row.groups = first.groups;
    row.groupedPct = Math.round(((first.grouped ?? 0) / n) * 1000) / 10;
    row.jobPeakRssMb = MB(mem.peak());
    row.jobRssGrowthMb = MB(mem.peak() - before.rss);
    row.jobJsPeakGrowthMb = MB(mem.heap() - before.heapUsed - before.arrayBuffers);
    mem.reset();
    const beforeLook = process.memoryUsage();
    // 100 new companies between rebuilds.
    const extra = Array.from({ length: 100 }, (_, j) => ({ name: `Synthetic perf company new ${j}`, e: { site_text: { source: "website", value: `${real[j % real.length]!.text} (synthetic new ${j})` } } }));
    for (const x of extra) textOf.set(topicQuery(companyTopicText({ siteText: x.e.site_text.value })!), quantize(realVectors[extra.indexOf(x) % real.length]!));
    await db.query("insert into public.companies (workspace_id, name, enrichment) select $1, x.name, x.e from jsonb_to_recordset($2::jsonb) as x(name text, e jsonb)", [ws, JSON.stringify(extra)]);
    t0 = performance.now();
    const inc = await refreshTopics(deps as never, ws, ctx);
    row.incrementalMs = Math.round(performance.now() - t0);
    row.incrementalAssigned = inc.assigned;
    // Similar companies through the engine's RPC, as the owner.
    const pg = wrapLocalPg(db);
    const rpc = topicsRpc(pg).get("climbos_similar_companies")!;
    const someone = (await db.query<{ id: string }>("select id from public.companies where workspace_id = $1 limit 10", [ws])).rows.map((x) => x.id);
    const caller = { role: "authenticated" as const, claims: { sub: user, role: "authenticated" as const } };
    t0 = performance.now();
    await rpc({ ws, seeds: [someone[0]], lim: 50 }, caller);
    row.similarColdMs = Math.round(performance.now() - t0);
    t0 = performance.now();
    await rpc({ ws, seeds: [someone[1]], lim: 50 }, caller);
    row.similarWarmMs = Math.round(performance.now() - t0);
    // Look-alikes against 10 example customers, with every company rescored.
    await db.query("insert into public.lead_settings (workspace_id, lookalike_on, lookalike_seeds) values ($1, true, $2::uuid[]) on conflict (workspace_id) do update set lookalike_on = true, lookalike_seeds = excluded.lookalike_seeds", [ws, someone]);
    t0 = performance.now();
    const look = await refreshLookalikes(deps as never, ws, { force: true });
    row.lookalikesMs = Math.round(performance.now() - t0);
    row.lookalikesRescored = look.rescored;
    row.lookalikesRssGrowthMb = MB(mem.peak() - beforeLook.rss);
    row.lookalikesJsPeakGrowthMb = MB(mem.heap() - beforeLook.heapUsed - beforeLook.arrayBuffers);
    mem.stop();
    row.cliPeakMb = MB(c.peak());
    await db.close();
    sizes.push(row);
    console.log(row);
  }
  report.sizes = sizes;
  c.close();
  writeFileSync(OUT, `${JSON.stringify(report, null, 2)}\n`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
