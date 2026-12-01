// Runs every background job kind once in a built app, in the window runtime and then in the 1.1 Node
// runtime, on two copies of the same scratch data folder (seeded by the Node engine with companies,
// people and hiring signals), and compares what each kind did (docs/mac-architecture-plan.md stage 5).
//
//   TMPDIR=/private/tmp/… node apps/mac/scripts/task-check.mjs --app <climbOS Dev.app> [--companies 300] [--wait 240]
//
// Never the owner's data folder (scratchFolder refuses it). Every process started here is stopped.
import { spawn } from "node:child_process";
import { cpSync, existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { PGlite } from "@electric-sql/pglite";
import { parseArgs, scratchEnv, scratchFolder, seedWorkspace, signIn, startEngine, stopGroup, waitFor } from "./perf-check.mjs";

const argv = process.argv.slice(2);
const val = (name, dflt) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : dflt);
const opts = parseArgs(argv);
const COMPANIES = Number(val("--companies", "300"));
const WAIT_S = Number(val("--wait", "240"));
if (!opts.app || !existsSync(join(opts.app, "Contents", "MacOS", "climbos-mac"))) throw new Error("Pass --app <climbOS.app>.");

/** One job kind's first outcome in a run. */
function outcomes(log) {
  const queued = /task check: queued \d+ kinds: ([\w,]+)/.exec(log)?.[1]?.split(",") ?? [];
  const out = {};
  for (const line of log.split("\n")) {
    const task = /"task":"(\w+)"/.exec(line)?.[1];
    if (!task || out[task]) continue;
    if (/job done/.test(line)) out[task] = { ok: true, ms: Number(/"ms":(\d+)/.exec(line)?.[1] ?? 0) };
    else if (/job failed/.test(line)) out[task] = { ok: false, error: /"error":"((?:[^"\\]|\\.)*)"/.exec(line)?.[1]?.slice(0, 140) ?? "?" };
  }
  return { queued, out };
}

async function runApp(data, runtime) {
  const env = scratchEnv(data, { CLIMBOS_RUNTIME: runtime, CLIMBOS_RUN_TASKS: "all", CLIMBOS_PERF_TRACE: "0" });
  const child = spawn(join(opts.app, "Contents", "MacOS", "climbos-mac"), [], { env, stdio: ["ignore", "ignore", "pipe"], detached: true });
  let log = "";
  child.stderr.on("data", (d) => (log += d));
  const t0 = Date.now();
  try {
    await waitFor(`the task check to be queued (${runtime})`, () => /task check: queued/.test(log), 180_000, () => log.slice(-4000));
    const deadline = Date.now() + WAIT_S * 1000;
    for (;;) {
      const { queued, out } = outcomes(log);
      if (queued.every((k) => out[k]) || Date.now() > deadline) break;
      await sleep(1000);
    }
  } finally {
    stopGroup(child.pid);
    await Promise.race([new Promise((r) => child.once("exit", r)), sleep(15_000)]);
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // Stopped.
    }
  }
  const here = /(\d+) kinds run in this window, (\d+) in the engine/.exec(log);
  return { ...outcomes(log), seconds: Math.round((Date.now() - t0) / 1000), windowKinds: here ? Number(here[1]) : 0, engineKinds: here ? Number(here[2]) : 0, log };
}

/** Rows per public table, read with Node's PGlite after the app has quit. */
async function counts(data) {
  const db = new PGlite(join(data, "pg"));
  try {
    const tables = (await db.query("select tablename from pg_tables where schemaname = 'public' order by 1")).rows.map((r) => r.tablename);
    const out = {};
    for (const t of tables) out[t] = Number((await db.query(`select count(*)::int as n from public."${t}"`)).rows[0].n);
    out["(queued jobs left)"] = Number((await db.query("select count(*)::int as n from graphile_worker.local_jobs").catch(() => ({ rows: [{ n: -1 }] }))).rows[0].n);
    return out;
  } finally {
    await db.close();
  }
}

const data = scratchFolder();
console.log(`scratch data: ${data}`);
const seed = startEngine(data, scratchEnv(data, { CLIMBOS_PERF_TRACE: "0", CLIMBOS_RUNTIME: "node" }), opts);
try {
  const baseUrl = await waitFor("the engine's local server", () => /local server at (http:\/\/127\.0\.0\.1:\d+)/.exec(seed.log())?.[1], 120_000, seed.log);
  await waitFor("ready", () => seed.events.some((x) => x.event === "ready"), 180_000, seed.log);
  const s = await signIn(baseUrl, await seed.call("launch.url", { next: "/app" }));
  await seedWorkspace(s, COMPANIES, 2);
  await seed.call("shutdown").catch(() => {});
  await sleep(1500);
} finally {
  stopGroup(seed.child.pid);
}
const copies = { window: `${data}-window`, node: `${data}-node` };
for (const c of Object.values(copies)) cpSync(data, c, { recursive: true });

const results = {};
for (const runtime of ["window", "node"]) {
  results[runtime] = await runApp(copies[runtime], runtime);
  results[runtime].counts = await counts(copies[runtime]);
  console.log(`${runtime}: ${Object.keys(results[runtime].out).length}/${results[runtime].queued.length} kinds finished in ${results[runtime].seconds} s${runtime === "window" ? ` (${results.window.windowKinds} kinds in the window, ${results.window.engineKinds} in the engine)` : ""}`);
}

const kinds = [...new Set([...results.window.queued, ...results.node.queued])].sort();
let worse = 0;
console.log(`\n${"kind".padEnd(30)} ${"window".padEnd(44)} node`);
for (const k of kinds) {
  const show = (r) => (!r ? "no outcome" : r.ok ? `done ${r.ms} ms` : `failed: ${r.error}`);
  const w = results.window.out[k];
  const n = results.node.out[k];
  if (n?.ok && !w?.ok) worse++;
  console.log(`${k.padEnd(30)} ${show(w).slice(0, 44).padEnd(44)} ${show(n).slice(0, 60)}`);
}
const tables = Object.keys(results.node.counts).filter((t) => results.node.counts[t] !== results.window.counts[t]);
console.log(`\ntables whose row counts differ: ${tables.length ? tables.map((t) => `${t} ${results.window.counts[t]} vs ${results.node.counts[t]}`).join(", ") : "none"}`);
console.log(`kinds that worked in Node but not in the window: ${worse}`);
if (argv.includes("--logs")) for (const r of ["window", "node"]) console.log(`\n---- ${r} log (tail)\n${results[r].log.slice(-6000)}`);
process.exitCode = worse ? 1 : 0;
