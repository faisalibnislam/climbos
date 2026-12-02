#!/usr/bin/env node
// Measures climbOS's launch time and memory on a throwaway data folder and checks them against
// apps/mac/perf-budgets.json (docs/mac-architecture-plan.md, "Performance and memory").
//
//   node apps/mac/scripts/perf-check.mjs                       the engine alone (dist-engine/main.mjs + its helpers)
//   node apps/mac/scripts/perf-check.mjs --app <climbOS.app>   a built app: shell, engine, helpers and the window
// Options:
//   --idle S        seconds to settle before the idle reading (default 30); the app's idle reading is then the median of
//                   three readings 10 s apart, per part (IDLE_READINGS, IDLE_GAP_MS)
//   --soak M        minutes of scripted navigation and background jobs (default 10; 0 skips the soak)
//   --pages N       rounds over the main pages before the "after pages" reading (default 2)
//   --companies N   companies seeded into the scratch workspace (default 2000, with 2 people each)
//   --signals N     hiring signals per company (0 to 5, default 0); with any, the tour adds Leads › Opportunities,
//                   Signals and Intent, and intel_refresh scores them in the background (the intelligence engine)
//   --heap          write V8 heap snapshots of the engine after idle and after the soak (into the scratch folder,
//                   which is then kept)
//   --keep          keep the scratch data folder
//   --json FILE     also write the readings as JSON
//   --engine FILE   another build's dist-engine/main.mjs (comparisons; seeding and the engine-alone run use it)
//   --node-flags S  the engine's Node flags instead of the shell's (src-tauri/src/lib.rs ENGINE_NODE_FLAGS)
//   --log FILE      append the engine's (or the app's) log to FILE
//   --no-budget     print the table only, never fail
//
// It never touches /Applications/climbOS.app or the owner's data folder: everything runs on a new folder under the
// system's temporary folder (CLIMBOS_DATA_DIR), with Google sign-in skipped (CLIMBOS_DEV_USER), the local network off
// and the relay pointed at a closed port, so nothing reaches the team or the cloud. The app runs as its own copy
// beside an installed climbOS (a scratch data folder turns single-instance off). Exits 1 when a budget is exceeded.
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const MAC = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const BUDGETS_FILE = join(MAC, "perf-budgets.json");
const OWNER_DATA = join(homedir(), "Library", "Application Support", "app.climbos.climbOS");
export const DEV_USER = "Perf Check <perf@climbos.test>";
/** The shell's Node settings for the engine (src-tauri/src/lib.rs ENGINE_NODE_FLAGS). */
export const ENGINE_NODE_FLAGS = ["--max-semi-space-size=4", "--optimize-for-size"];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** The app's idle reading: the median of this many readings, this far apart (stage 5: one early reading failed a run). */
export const IDLE_READINGS = 3;
export const IDLE_GAP_MS = 10_000;

export function parseArgs(argv) {
  const val = (name, dflt) => {
    const i = argv.indexOf(name);
    return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : dflt;
  };
  return {
    app: argv.includes("--app") ? resolve(val("--app")) : null,
    idle: Number(val("--idle", 30)),
    soak: Number(val("--soak", 10)),
    pages: Number(val("--pages", 2)),
    companies: Number(val("--companies", 2000)),
    signals: Math.max(0, Math.min(5, Number(val("--signals", 0)))),
    heap: argv.includes("--heap"),
    keep: argv.includes("--keep") || argv.includes("--heap"),
    json: val("--json", null),
    budget: !argv.includes("--no-budget"),
    log: argv.includes("--log") ? resolve(val("--log")) : null,
    engine: argv.includes("--engine") ? resolve(val("--engine")) : join(MAC, "dist-engine", "main.mjs"),
    nodeFlags: argv.includes("--node-flags") ? val("--node-flags", "").split(" ").filter(Boolean) : ENGINE_NODE_FLAGS,
  };
}

// ---------------------------------------------------------------- processes

/** Every process: pid → { ppid, rssKb, command }. */
function processes() {
  const out = spawnSync("ps", ["-axo", "pid=,ppid=,rss=,command="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).stdout;
  const all = new Map();
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (m) all.set(Number(m[1]), { ppid: Number(m[2]), rssKb: Number(m[3]), command: m[4] });
  }
  return all;
}

const WEBKIT = /com\.apple\.WebKit\.(WebContent|GPU|Networking)/;

/** Which part of climbOS a process is, from its command line. */
export function classify(command) {
  if (/dist-engine\/(window-)?main\.mjs/.test(command)) return "engine";
  if (/next-server|apps\/web\/server\.js|desktop-server\.mjs/.test(command)) return "interface";
  // DuckDB: its own process before stage 2, the Directory's Rust host when the engine runs without the shell.
  if (/duck-child\.mjs|climbos-dirhost/.test(command)) return "duckdb";
  if (/climbos-mac(\s|$)/.test(command)) return "shell";
  // Native PostgreSQL (1.5.00): the server the shell starts from Resources/postgres and its backends ("postgres: …").
  if (/(^|\/)postgres(\s|$)|^postgres: /.test(command)) return "postgres";
  if (/WebKit\.WebContent/.test(command)) return "webcontent";
  if (WEBKIT.test(command)) return "webkit";
  return "other";
}

/** RSS per part: the root's process tree plus the WebKit processes that appeared after launch (they belong to launchd). */
export function readTree(rootPid, webkitPids) {
  const all = processes();
  const mine = new Set([rootPid]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [pid, p] of all) if (!mine.has(pid) && mine.has(p.ppid)) (mine.add(pid), (grew = true));
  }
  for (const pid of webkitPids) if (all.has(pid)) mine.add(pid);
  const pids = [...mine].filter((pid) => all.has(pid));
  const fp = footprints(pids);
  const parts = {};
  const rss = {};
  const detail = [];
  for (const pid of pids) {
    const part = classify(all.get(pid).command);
    // Physical footprint (what Activity Monitor calls Memory: dirty and compressed pages, no shared libraries); RSS
    // when footprint can't read the process.
    parts[part] = (parts[part] ?? 0) + (fp.get(pid) ?? all.get(pid).rssKb * 1024);
    rss[part] = (rss[part] ?? 0) + all.get(pid).rssKb * 1024;
    detail.push({ pid, part, mb: Math.round((fp.get(pid) ?? all.get(pid).rssKb * 1024) / 1048576) });
  }
  const mb = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v / 1048576)]));
  const p = mb(parts);
  return { parts: p, total: Object.values(p).reduce((a, b) => a + b, 0), rss: mb(rss), processes: detail };
}

/** pid → physical footprint in bytes (macOS footprint(1)). */
export function footprints(pids) {
  const out = new Map();
  if (!pids.length) return out;
  const r = spawnSync("footprint", ["--noCategories", "-f", "bytes", ...pids.map(String)], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  for (const m of (r.stdout ?? "").matchAll(/\[(\d+)\][^\n]*\n[\s\S]*?phys_footprint: (\d+) B/g)) out.set(Number(m[1]), Number(m[2]));
  return out;
}

const webkitNow = () => new Set([...processes()].filter(([, p]) => WEBKIT.test(p.command)).map(([pid]) => pid));

/**
 * The WebKit processes working for one app (`hostPid`, the shell): launchd runs them, not the app, so they aren't in
 * its process tree, but launchd lists them under the app's own pid domain (`launchctl print pid/<host>`, lines like
 * `  33743  -  com.apple.WebKit.WebContent.<uuid>`). Other apps' WebKit processes are never counted. Null when
 * launchctl can't say (then the caller falls back to "started after launch").
 */
export function webkitOf(hostPid) {
  const r = spawnSync("launchctl", ["print", `pid/${hostPid}`], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0 || !r.stdout) return null;
  return webkitPidsIn(r.stdout);
}

/** The pids of running WebKit services in `launchctl print pid/…` output (0 = not running). */
export function webkitPidsIn(text) {
  const pids = new Set();
  for (const m of text.matchAll(/^\s+(\d+)\s+\S+\s+com\.apple\.WebKit\.(WebContent|GPU|Networking)\b/gm)) if (Number(m[1]) > 0) pids.add(Number(m[1]));
  return pids;
}

/** Readings over a few seconds, the median of each part (RSS jumps around while the garbage collector runs). */
async function settle(rootPid, webkitPids, n = 5, gap = 1000) {
  const rs = [];
  for (let i = 0; i < n; i++) {
    rs.push(readTree(rootPid, webkitPids()));
    if (i < n - 1) await sleep(gap);
  }
  const median = (xs) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  const keys = [...new Set(rs.flatMap((r) => Object.keys(r.parts)))];
  const parts = Object.fromEntries(keys.map((k) => [k, median(rs.map((r) => r.parts[k] ?? 0))]));
  return { parts, total: Object.values(parts).reduce((a, b) => a + b, 0), processes: rs.at(-1).processes };
}

// ---------------------------------------------------------------- the engine (stdin/stdout lines)

/** Starts the engine alone, the way the shell does, and speaks its line protocol. */
export function startEngine(data, env, opts) {
  const node = [join(MAC, "src-tauri", "binaries", `node-${process.arch === "arm64" ? "aarch64" : "x86_64"}-apple-darwin`), process.execPath].find((p) => existsSync(p));
  const t0 = Date.now();
  const child = spawn(node, [...opts.nodeFlags, opts.engine], { env, stdio: ["pipe", "pipe", "pipe"], detached: true });
  const waiting = new Map();
  const events = [];
  let nextId = 1;
  let log = "";
  child.stderr.on("data", (d) => (log = (log + d).slice(-20000)));
  if (opts.log) child.stderr.pipe(createWriteStream(opts.log, { flags: "a" }));
  createInterface({ input: child.stdout }).on("line", (line) => {
    let m;
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (m.id && waiting.has(m.id)) {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error) w.reject(new Error(m.error));
      else w.resolve(m.result);
    } else if (m.event) events.push({ ...m, at: Date.now() - t0 });
    // The engine asks the shell for things (page reader, mDNS, models): there's no shell here.
    if (m.event === "shell" && m.requestId) child.stdin.write(`${JSON.stringify({ id: 0, method: "shell.result", params: { requestId: m.requestId, error: "No shell in perf-check." } })}\n`);
  });
  const call = (method, params) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      waiting.set(id, { resolve, reject });
      child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  return { child, t0, events, call, log: () => log };
}

export async function waitFor(what, test, timeoutMs, log) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await test();
    if (v) return v;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${what}.\n${log?.() ?? ""}`.trim());
}

// ---------------------------------------------------------------- the workspace (local REST, as the dev user)

const PUBLISHABLE = "sb_publishable_climbos_local";

/** Signs in through a one-time launch address: the session cookie for pages and the access token for REST. */
export async function signIn(baseUrl, launchUrl) {
  const r = await fetch(launchUrl, { redirect: "manual" });
  const set = r.headers.get("set-cookie") ?? "";
  const cookie = set.split(";")[0];
  const value = decodeURIComponent(cookie.slice(cookie.indexOf("=") + 1));
  const session = JSON.parse(Buffer.from(value.replace(/^base64-/, ""), "base64url").toString("utf8"));
  return { cookie, token: session.access_token, baseUrl };
}

export async function rest(s, method, path, body, prefer) {
  const r = await fetch(`${s.baseUrl}${path}`, {
    method,
    headers: { apikey: PUBLISHABLE, authorization: `Bearer ${s.token}`, "content-type": "application/json", ...(prefer ? { prefer } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

export async function seedWorkspace(s, companies, signals = 0) {
  const slug = "perf-check";
  const wsId = await rest(s, "POST", "/rest/v1/rpc/create_workspace", { ws_name: "Perf check", ws_slug: slug });
  for (let i = 0; i < companies; i += 500) {
    const rows = Array.from({ length: Math.min(500, companies - i) }, (_, j) => ({ workspace_id: wsId, name: `Company ${i + j}`, domain: `company-${i + j}.example`, city: ["London", "Leeds", "Austin", "Berlin"][(i + j) % 4], category: ["Accounting", "Dental", "Software", "Retail"][(i + j) % 4] }));
    const made = await rest(s, "POST", "/rest/v1/companies?select=id", rows, "return=representation");
    const people = made.flatMap((c, k) => [0, 1].map((n) => ({ workspace_id: wsId, company_id: c.id, full_name: `Person ${i + k}-${n}`, email: `p${n}@company-${i + k}.example`, role: n ? "Head of Sales" : "Founder" })));
    await rest(s, "POST", "/rest/v1/contacts", people, "return=minimal");
    if (signals > 0) {
      // Hiring signals through the app's own function (at most 5 per call), eight companies at a time.
      const titles = ["Hiring a payroll manager", "Hiring two warehouse operatives", "Hiring a head of marketing", "Hiring a site manager", "Hiring a finance director"];
      for (let k = 0; k < made.length; k += 8) {
        await Promise.all(
          made.slice(k, k + 8).map((c, j) =>
            rest(s, "POST", "/rest/v1/rpc/record_company_signals", {
              company: c.id,
              signals: Array.from({ length: signals }, (_, n) => ({ kind: "hiring", title: titles[(i + k + j + n) % titles.length], detail: { perf_check: true } })),
            }),
          ),
        );
      }
    }
  }
  return { wsId, slug };
}

/** The pages a person opens most: every area's first page, ending on the Overview (where idle is measured). */
export function mainPages(slug, intel = false) {
  const a = `/app/${slug}`;
  const intelPages = intel ? [`${a}/leads/opportunities`, `${a}/leads/signals`, `${a}/leads/intent`] : [];
  return [...intelPages, "/admin", "/admin/settings", `${a}/settings/profile`, `${a}/settings/team`, `${a}/leads/companies`, `${a}/leads/contacts`, `${a}/leads/pipeline`, `${a}/outreach/campaigns`, `${a}/outreach/unibox`, `${a}/plan`, `${a}/journeys`, `${a}/calendar`, `${a}/measure`, `${a}/insights`, a];
}

async function visit(s, path) {
  const t = Date.now();
  const r = await fetch(`${s.baseUrl}${path}`, { headers: { cookie: s.cookie }, redirect: "manual" });
  await r.arrayBuffer();
  return { path, status: r.status, ms: Date.now() - t };
}

/** Background work during the soak: a few new companies and a re-score of the workspace every minute. */
async function backgroundWork(s, wsId, round) {
  const rows = Array.from({ length: 25 }, (_, j) => ({ workspace_id: wsId, name: `Soak ${round}-${j}`, domain: `soak-${round}-${j}.example` }));
  await rest(s, "POST", "/rest/v1/companies", rows, "return=minimal");
  await rest(s, "POST", "/rest/v1/rpc/enqueue_job", { ws: wsId, kind: "rescore_companies", payload: {} });
}

// ---------------------------------------------------------------- budgets and the table

/** Budget problems: each reading over its limit. Limits are MB for memory, ms for time. */
export function overBudget(result, budgets) {
  const problems = [];
  const over = (label, value, limit) => {
    if (limit !== undefined && value !== undefined && value !== null && value > limit) problems.push(`${label}: ${value} > ${limit}`);
  };
  const mode = result.mode;
  const b = budgets?.[mode] ?? {};
  for (const [k, limit] of Object.entries(b.launchMs ?? {})) over(`launch ${k} (ms)`, result.launch?.[k], limit);
  for (const [k, limit] of Object.entries(b.idleMB ?? {})) over(`idle ${k} (MB)`, k === "total" ? result.idle?.total : result.idle?.parts?.[k], limit);
  for (const [k, limit] of Object.entries(b.pagesMB ?? {})) over(`after pages ${k} (MB)`, k === "total" ? result.pages?.total : result.pages?.parts?.[k], limit);
  for (const [k, limit] of Object.entries(b.soakGrowthMB ?? {})) over(`soak growth ${k} (MB)`, result.soak?.growth?.[k], limit);
  return problems;
}

function table(result) {
  const cols = ["shell", "engine", "interface", "duckdb", "webcontent", "webkit", "other"];
  const rows = [["idle", result.idle], ["after pages", result.pages], ["soak start", result.soak?.start], ["soak end", result.soak?.end]].filter(([, r]) => r);
  const present = cols.filter((c) => rows.some(([, r]) => r.parts[c]));
  const lines = [];
  lines.push(`climbOS perf check (${result.mode}${result.app ? `: ${result.app}` : ""})`);
  lines.push("");
  lines.push(`launch: first window ${result.launch.firstWindow ?? "–"} ms · engine answers ${result.launch.engineAnswers} ms · ready ${result.launch.ready} ms`);
  if (result.interfaceUrl) lines.push(`interface: ${new URL(result.interfaceUrl).protocol}// · engine listening on ${result.engineListens?.length ? result.engineListens.join(", ") : "no TCP port"}`);
  lines.push("");
  lines.push(["Memory (MB)".padEnd(12), ...present.map((c) => c.padStart(11)), "total".padStart(8)].join(""));
  for (const [name, r] of rows) lines.push([name.padEnd(12), ...present.map((c) => String(r.parts[c] ?? "–").padStart(11)), String(r.total).padStart(8)].join(""));
  const counts = (r) => Object.entries(Object.groupBy(r?.processes ?? [], (p) => p.part)).filter(([, ps]) => ps.length > 1).map(([k, ps]) => `${k} ${ps.length} processes (${ps.map((p) => p.mb).join(" + ")} MB)`);
  if (counts(result.idle).length) lines.push(`(idle: ${counts(result.idle).join("; ")})`);
  if (result.soak?.growth) lines.push(["growth".padEnd(12), ...present.map((c) => String(result.soak.growth[c] ?? "–").padStart(11)), String(result.soak.growth.total).padStart(8)].join(""));
  for (const [at, m] of Object.entries(result.engineMemory ?? {})) lines.push(`engine ${at}: rss ${m.rss} MB, V8 heap ${m.heapUsed}/${m.heapTotal} MB, external ${m.external} MB (array buffers ${m.arrayBuffers} MB)${m.loopMax !== null ? `, event loop held up p99 ${m.loopP99} ms, longest ${m.loopMax} ms` : ""}`);
  if (result.soak?.loopMaxMs !== undefined) lines.push(`engine event loop during the soak: longest hold-up ${result.soak.loopMaxMs} ms`);
  if (result.heap?.idle !== undefined) lines.push("", `engine V8 heap used: idle ${result.heap.idle} MB, after pages ${result.heap.pages} MB${result.heap.soak !== undefined ? `, after soak ${result.heap.soak} MB` : ""}`);
  if (result.slowPages?.length) lines.push("", `slowest pages: ${result.slowPages.map((p) => `${p.path} ${p.ms} ms`).join(", ")}`);
  return lines.join("\n");
}

// ---------------------------------------------------------------- the run

export function scratchFolder() {
  const data = realpathSync(mkdtempSync(join(tmpdir(), "climbos-perf-")));
  // Never the owner's folder, whatever the temporary folder turns out to be.
  if (data === OWNER_DATA || data.startsWith(`${OWNER_DATA}/`)) throw new Error(`Refusing to use ${data}.`);
  return data;
}

export function scratchEnv(data, extra = {}) {
  const env = { ...process.env, CLIMBOS_DATA_DIR: data, CLIMBOS_DEV_USER: DEV_USER, CLIMBOS_DEV_TEAM: "start", CLIMBOS_LAN: "off", CLIMBOS_RELAY_URL: "http://127.0.0.1:9", CLIMBOS_UPDATES: "off", CLIMBOS_PERF_TRACE: "1", ...extra };
  delete env.CLIMBOS_TEAM_JSON;
  return env;
}

export function stopGroup(pid) {
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    // Gone already.
  }
}

/** The engine alone: launch, seed, idle, pages over HTTP, soak over HTTP. */
async function runEngine(opts, data) {
  const e = startEngine(data, scratchEnv(data), opts);
  const result = { mode: "engine", launch: {}, heap: {} };
  try {
    const baseUrl = await waitFor("the engine's local server", () => /local server at (http:\/\/127\.0\.0\.1:\d+)/.exec(e.log())?.[1], 120_000, e.log);
    await waitFor("an answer", () => fetch(`${baseUrl}/__climbos/health`).then(() => true, () => false), 30_000, e.log);
    result.launch.engineAnswers = Date.now() - e.t0;
    await waitFor("ready", () => e.events.some((x) => x.event === "ready"), 180_000, e.log);
    result.launch.ready = e.events.find((x) => x.event === "ready").at;
    const s = await signIn(baseUrl, await e.call("launch.url", { next: "/app" }));
    const { wsId, slug } = await seedWorkspace(s, opts.companies, opts.signals);
    const pages = mainPages(slug, opts.signals > 0);
    // Warm each page once (Next.js compiles nothing at run time, but its caches and the engine's fill up).
    for (const p of pages) await visit(s, p);
    const toMB = (m) => ({ rss: Math.round(m.rss / 1048576), heapUsed: Math.round(m.heap.used_heap_size / 1048576), heapTotal: Math.round(m.heapTotal / 1048576), external: Math.round(m.external / 1048576), arrayBuffers: Math.round(m.arrayBuffers / 1048576), loopP99: m.loop ? Math.round(m.loop.p99) : null, loopMax: m.loop ? Math.round(m.loop.max) : null });
    result.engineMemory = {};
    const heapMB = async (at) => {
      // An engine from before perf.memory (comparisons with --engine) has no figures.
      const raw = await e.call("perf.memory").catch(() => null);
      if (!raw) return undefined;
      const m = toMB(raw);
      result.engineMemory[at] = m;
      return m.heapUsed;
    };
    await sleep(opts.idle * 1000);
    result.idle = await settle(e.child.pid, () => []);
    result.heap.idle = await heapMB("idle");
    if (opts.heap) result.heap.idleSnapshot = await e.call("perf.snapshot").catch(() => null);
    const timings = [];
    for (let i = 0; i < opts.pages; i++) for (const p of pages) timings.push(await visit(s, p));
    await sleep(5000);
    result.pages = await settle(e.child.pid, () => []);
    result.heap.pages = await heapMB("pages");
    result.slowPages = [...timings].sort((a, b) => b.ms - a.ms).slice(0, 3);
    const bad = timings.filter((t) => t.status >= 400);
    if (bad.length) result.pageErrors = [...new Set(bad.map((t) => `${t.path} ${t.status}`))];
    if (opts.soak > 0) {
      let loopMax = 0;
      result.soak = await soak(opts, e.child.pid, () => [], async (round) => {
        for (const p of pages) await visit(s, p);
        await backgroundWork(s, wsId, round).catch((err) => console.error(`  background work: ${err.message}`));
      }, async () => {
        const m = await e.call("perf.memory").catch(() => null);
        loopMax = Math.max(loopMax, Math.round(m?.loop?.max ?? 0));
      });
      result.soak.loopMaxMs = loopMax;
    }
    if (opts.soak > 0) {
      result.heap.soak = await heapMB("soak");
      if (opts.heap) result.heap.soakSnapshot = await e.call("perf.snapshot").catch(() => null);
    }
    return result;
  } finally {
    await e.call("shutdown").catch(() => {});
    await sleep(3000);
    stopGroup(e.child.pid);
  }
}

/** Soak: `step(round)` about once a minute (it also visits pages), RSS every 15 s; growth = last minute against the second. */
async function soak(opts, rootPid, webkitPids, step, probe = async () => {}) {
  const end = Date.now() + opts.soak * 60_000;
  const samples = [];
  let round = 0;
  let nextStep = Date.now();
  while (Date.now() < end) {
    if (Date.now() >= nextStep) {
      await step(round++);
      nextStep += 60_000;
    }
    samples.push({ at: Date.now(), ...readTree(rootPid, webkitPids()) });
    await probe();
    await sleep(15_000);
  }
  const t0 = samples[0].at;
  const window = (from, to) => samples.filter((x) => x.at - t0 >= from && x.at - t0 < to);
  const median = (rs, k) => {
    const xs = rs.map((r) => (k === "total" ? r.total : (r.parts[k] ?? 0))).sort((a, b) => a - b);
    return xs[Math.floor(xs.length / 2)] ?? 0;
  };
  const minute = 60_000;
  const first = window(minute, 2 * minute).length ? window(minute, 2 * minute) : samples.slice(0, 4);
  const last = samples.filter((x) => x.at >= samples.at(-1).at - minute);
  const keys = [...new Set(samples.flatMap((x) => Object.keys(x.parts)))];
  const summary = (rs) => ({ parts: Object.fromEntries(keys.map((k) => [k, median(rs, k)])), total: median(rs, "total") });
  const start = summary(first);
  const finish = summary(last);
  const growth = Object.fromEntries([...keys, "total"].map((k) => [k, (k === "total" ? finish.total - start.total : finish.parts[k] - start.parts[k])]));
  return { minutes: opts.soak, samples: samples.map((x) => ({ s: Math.round((x.at - t0) / 1000), total: x.total, ...x.parts })), start, end: finish, growth };
}

/** The interface rather than the launch page: the bundle on the shell's scheme, or the Node engine's local server. */
export const isInterface = (url) => url.startsWith("climbos://") || url.startsWith("http://127.0.0.1");

/** TCP ports the app's engine listens on (none in window mode with the bundle: no local web server). */
export function engineListening(app) {
  const pid = spawnSync("pgrep", ["-f", join(app, "Contents", "Resources", "dist-engine")], { encoding: "utf8" }).stdout.trim().split("\n")[0];
  if (!pid) return null;
  const out = spawnSync("lsof", ["-a", "-p", pid, "-iTCP", "-sTCP:LISTEN", "-P", "-n", "-Fn"], { encoding: "utf8" }).stdout;
  return out.split("\n").filter((l) => l.startsWith("n")).map((l) => l.slice(1));
}

/** A built app: seeds the folder with the engine alone first, then launches the app on it and tours the pages in its window. */
async function runApp(opts, data) {
  // A workspace with data, made by the engine on its own (the app's window would stop at onboarding).
  const seed = startEngine(data, scratchEnv(data), opts);
  let slug;
  try {
    const baseUrl = await waitFor("the engine's local server", () => /local server at (http:\/\/127\.0\.0\.1:\d+)/.exec(seed.log())?.[1], 120_000, seed.log);
    await waitFor("ready", () => seed.events.some((x) => x.event === "ready"), 180_000, seed.log);
    const s = await signIn(baseUrl, await seed.call("launch.url", { next: "/app" }));
    ({ slug } = await seedWorkspace(s, opts.companies, opts.signals));
  } finally {
    await seed.call("shutdown").catch(() => {});
    await sleep(3000);
    stopGroup(seed.child.pid);
  }

  const exe = join(opts.app, "Contents", "MacOS", "climbos-mac");
  const tour = join(data, "perf-tour.txt");
  writeFileSync(tour, "");
  const before = webkitNow();
  const t0 = Date.now();
  const child = spawn(exe, [], { env: scratchEnv(data, { CLIMBOS_PERF_NAV: tour }), stdio: ["ignore", "ignore", "pipe"], detached: true });
  if (opts.log) child.stderr.pipe(createWriteStream(opts.log, { flags: "a" }));
  const result = { mode: "app", app: opts.app, launch: {}, heap: {} };
  let log = "";
  const loads = [];
  createInterface({ input: child.stderr }).on("line", (line) => {
    log = `${log}${line}\n`.slice(-20000);
    const m = /^\[perf\] page_loaded (\d+) (\S+)/.exec(line);
    if (m) loads.push({ ms: Number(m[1]), url: m[2], at: Date.now() - t0 });
    if (/local server at|interface on climbos:/.test(line) && result.launch.engineServer === undefined) result.launch.engineServer = Date.now() - t0;
  });
  // This app's WebKit processes, from launchd's list for the shell (other apps' never count); if launchctl can't say,
  // the WebKit processes that started after launch, as before.
  const webkitPids = () => [...(webkitOf(child.pid) ?? new Set([...webkitNow()].filter((p) => !before.has(p))))];
  try {
    const first = await waitFor("the first window", () => loads.find((l) => !isInterface(l.url)), 60_000, () => log);
    result.launch.firstWindow = first.ms;
    // Window mode with the bundle (stage 5): the shell serves the interface on climbos://, and the engine answers once
    // it has said so (no local server to ask). The Node engine (CLIMBOS_RUNTIME=node) still has its local server.
    const answering = await waitFor("the engine", () => /interface on climbos:/.test(log) || /local server at (http:\/\/127\.0\.0\.1:\d+)/.exec(log)?.[1], 120_000, () => log);
    if (typeof answering === "string") await waitFor("an answer", () => fetch(`${answering}/__climbos/health`).then(() => true, () => false), 30_000, () => log);
    result.launch.engineAnswers = Date.now() - t0;
    const ready = await waitFor("the interface in the window", () => loads.find((l) => isInterface(l.url)), 180_000, () => log);
    result.launch.ready = ready.at;
    result.interfaceUrl = ready.url;
    // No local web server in window mode: the engine listens on no TCP port (an OAuth connection opens one briefly).
    result.engineListens = engineListening(opts.app);
    const pages = mainPages(slug, opts.signals > 0);
    // One round to warm up, then idle.
    const tourRound = async (pause) => {
      const n = loads.length;
      writeFileSync(tour, `${pause}\n${pages.join("\n")}\n`);
      await waitFor("a round of pages", () => loads.length >= n + pages.length, pages.length * (pause + 30_000), () => log);
      writeFileSync(tour, "");
    };
    await tourRound(1500);
    await sleep(opts.idle * 1000);
    // Idle is the median of three readings 10 s apart (per part), so one process that hasn't settled yet at the first
    // reading (the shell handing over database files, the main window's layers after the tour) doesn't fail a release.
    result.idle = await settle(child.pid, webkitPids, IDLE_READINGS, IDLE_GAP_MS);
    for (let i = 0; i < opts.pages; i++) await tourRound(1500);
    await sleep(5000);
    result.pages = await settle(child.pid, webkitPids);
    if (opts.soak > 0) {
      writeFileSync(tour, `3000\n${pages.join("\n")}\n`);
      // Background work through REST needs a session: the engine signs in this script's requests only through
      // the shell, so the soak's background work is the engine's own minute-by-minute crontab here.
      result.soak = await soak(opts, child.pid, webkitPids, async () => {});
      writeFileSync(tour, "");
    }
    return result;
  } finally {
    child.kill("SIGTERM");
    await sleep(6000);
    stopGroup(child.pid);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
}

/** Runs the check; options as parseArgs gives them (missing ones take its defaults). */
export async function perfCheck(options) {
  const opts = { ...parseArgs([]), ...options };
  const data = scratchFolder();
  console.log(`Scratch data folder: ${data}`);
  try {
    const result = opts.app ? await runApp(opts, data) : await runEngine(opts, data);
    result.dataDir = opts.keep ? data : null;
    return result;
  } finally {
    if (!opts.keep) rmSync(data, { recursive: true, force: true });
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.app && !existsSync(join(opts.app, "Contents", "MacOS", "climbos-mac"))) throw new Error(`${opts.app} isn't a climbOS app.`);
  if (opts.app && realpathSync(opts.app) === "/Applications/climbOS.app") console.log("Measuring the installed app on a scratch folder (it runs as a separate copy; the running one is left alone).");
  if (!opts.app && !existsSync(opts.engine)) throw new Error("Build the engine first: pnpm --filter @climbos/mac engine:build (and web:build).");
  const result = await perfCheck(opts);
  console.log(`\n${table(result)}`);
  if (result.pageErrors?.length) console.log(`\npages that failed: ${result.pageErrors.join(", ")}`);
  if (opts.json) writeFileSync(opts.json, JSON.stringify(result, null, 2));
  const budgets = existsSync(BUDGETS_FILE) ? JSON.parse(readFileSync(BUDGETS_FILE, "utf8")) : null;
  const problems = opts.budget ? overBudget(result, budgets) : [];
  if (problems.length) {
    console.error(`\nOver budget (${BUDGETS_FILE}):\n  ${problems.join("\n  ")}`);
    process.exit(1);
  }
  if (opts.budget && budgets) console.log("\nWithin budget.");
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    console.error(`perf-check: ${e.message ?? e}`);
    process.exit(2);
  });
}
