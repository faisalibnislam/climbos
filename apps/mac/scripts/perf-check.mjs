#!/usr/bin/env node
// Measures climbOS's launch time and memory on a throwaway data folder and checks them against
// apps/mac/perf-budgets.json (docs/mac-architecture-plan.md, "Performance and memory"; docs/native-rust-plan.md).
//
//   node apps/mac/scripts/perf-check.mjs --app <climbOS.app>   a built app: the Rust process, native PostgreSQL and the
//                                                                interface's window (1.5.00: no Node, no background window)
// Options:
//   --idle S        seconds to settle before the idle reading (default 30); the idle reading is then the median of
//                   three readings 10 s apart, per part (IDLE_READINGS, IDLE_GAP_MS)
//   --soak M        minutes of scripted navigation and background jobs (default 10; 0 skips the soak)
//   --pages N       rounds over the main pages before the "after pages" reading (default 2)
//   --companies N   companies seeded into the scratch workspace (default 2000, with 2 people each)
//   --signals N     hiring signals per company (0 to 5, default 0); with any, the tour adds Leads › Opportunities,
//                   Signals and Intent, and intel_refresh scores them in the background (the intelligence engine)
//   --keep          keep the scratch data folder
//   --json FILE     also write the readings as JSON
//   --log FILE      append the app's log to FILE
//   --no-budget     print the table only, never fail
//   --reload        the soak loads each page afresh every 3 s instead of moving between pages inside the interface
//                   (its router, as clicking a link does; the default since 1.5.00). A full load every 3 s mostly
//                   measures WebKit's page and resource caches; the in-app tour measures what the interface keeps.
//   --spa           accepted for older scripts; the in-app tour is the default
//
// It never touches /Applications/climbOS.app or the owner's data folder: everything runs on a new folder under the
// system's temporary folder (CLIMBOS_DATA_DIR), with Google sign-in skipped (CLIMBOS_DEV_USER), the local network off
// and the relay pointed at a closed port, so nothing reaches the team or the cloud. The app runs as its own copy
// beside an installed climbOS (a scratch data folder turns single-instance off). The workspace is seeded straight into
// the app's PostgreSQL over its Unix socket, as the signed-in person (the same role and claims the app's gateway
// uses). A Node process or a second web window in the app's tree fails the budget ("engine" 0). Exits 1 when a budget
// is exceeded.
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const MAC = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const BUDGETS_FILE = join(MAC, "perf-budgets.json");
const OWNER_DATA = join(homedir(), "Library", "Application Support", "app.climbos.climbOS");
export const DEV_USER = "Perf Check <perf@climbos.test>";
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
    keep: argv.includes("--keep"),
    json: val("--json", null),
    budget: !argv.includes("--no-budget"),
    log: argv.includes("--log") ? resolve(val("--log")) : null,
    // In-app navigation by default (1.5.00): full reloads every 3 s mostly measure WebKit's page cache; --reload keeps that tour.
    spa: !argv.includes("--reload"),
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
  // A Node engine (1.0-1.2): none since 1.5.00, and its budget is 0.
  if (/dist-engine\/(window-)?main\.mjs|\/MacOS\/node(\s|$)/.test(command)) return "engine";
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
  const byPart = Object.groupBy(pids, (pid) => classify(all.get(pid).command));
  const parts = {};
  const summed = {};
  const shared = {};
  const rss = {};
  const detail = [];
  for (const [part, ps] of Object.entries(byPart)) {
    // Physical footprint (what Activity Monitor calls Memory: dirty and compressed pages, no shared libraries), read
    // for the part's processes together so memory they share is counted once (see footprintGroup); RSS for a process
    // footprint can't read.
    const g = footprintGroup(ps);
    const unread = ps.filter((pid) => !g.each.has(pid)).reduce((a, pid) => a + all.get(pid).rssKb * 1024, 0);
    const privateSum = [...g.each.values()].reduce((a, e) => a + e.private, 0);
    parts[part] = (g.total ?? 0) + unread;
    summed[part] = [...g.each.values()].reduce((a, e) => a + e.footprint, 0) + unread;
    shared[part] = Math.max(0, (g.total ?? 0) - privateSum);
    rss[part] = ps.reduce((a, pid) => a + all.get(pid).rssKb * 1024, 0);
    for (const pid of ps) {
      const e = g.each.get(pid);
      detail.push({ pid, part, mb: Math.round((e?.footprint ?? all.get(pid).rssKb * 1024) / 1048576), privateMb: e ? Math.round(e.private / 1048576) : null });
    }
  }
  const mb = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v / 1048576)]));
  const p = mb(parts);
  return { parts: p, total: Object.values(p).reduce((a, b) => a + b, 0), summed: mb(summed), shared: mb(shared), rss: mb(rss), processes: detail };
}

/**
 * Physical footprint of a group of processes, with memory they share counted once (macOS footprint(1) de-duplicates
 * multiply-mapped objects when given several processes and prints a "Summary Footprint").
 *
 * Why it matters: PostgreSQL's shared memory (shared_buffers, about 76 MB here) is one mapping every backend inherits
 * from the server, and each process's own phys_footprint includes every page of it that process has touched. Adding
 * up per-process footprints counted those pages once per backend (up to ~10 times), which made "postgres" look like
 * it grew by hundreds of MB as backends read more of the same buffers.
 *
 * Returns `total` (bytes, shared counted once; null when footprint read none of them) and `each`: pid →
 * { footprint: the process's own phys_footprint, private: its dirty memory nobody else in the group maps }.
 */
export function footprintGroup(pids) {
  if (!pids.length) return { total: 0, each: new Map() };
  const r = spawnSync("footprint", ["-f", "bytes", ...pids.map(String)], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return parseFootprint(r.stdout ?? "");
}

/** footprint(1) output (`-f bytes`, with categories) → { total, each } as footprintGroup returns. */
export function parseFootprint(text) {
  const each = new Map();
  // Each process's block starts with "name [pid]: 64-bit    Footprint: N B"; the summary block with "Summary Footprint".
  const blocks = text.split(/^={10,}\s*$/m);
  for (let i = 0; i < blocks.length; i++) {
    const head = /\[(\d+)\]: [^\n]*Footprint: (\d+) B/.exec(blocks[i]);
    if (!head) continue;
    const body = blocks[i + 1] ?? "";
    const pid = Number(head[1]);
    const phys = /phys_footprint: (\d+) B/.exec(body);
    // The first TOTAL row is the process's private memory; "Shared with …" tables follow it.
    const own = body.split(/^Shared with /m)[0];
    const totalRow = /^\s*(\d+) B\s+\d+ B\s+\d+ B\s+\d+\s+TOTAL\s*$/m.exec(own);
    const footprint = Number(phys?.[1] ?? head[2]);
    each.set(pid, { footprint, private: totalRow ? Number(totalRow[1]) : footprint });
  }
  const summary = /Summary Footprint: (\d+) B/.exec(text);
  const total = summary ? Number(summary[1]) : each.size ? [...each.values()].reduce((a, e) => a + e.footprint, 0) : null;
  return { total, each };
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
  const of = (field) => Object.fromEntries(keys.map((k) => [k, median(rs.map((r) => r[field]?.[k] ?? 0))]));
  const parts = of("parts");
  return { parts, total: Object.values(parts).reduce((a, b) => a + b, 0), summed: of("summed"), shared: of("shared"), processes: rs.at(-1).processes };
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

// ---------------------------------------------------------------- the workspace (the app's PostgreSQL, as the person)

/** The app's PostgreSQL socket folder for a data folder (src-tauri/src/postgres.rs socket_dir). */
export function socketDir(data) {
  const inside = join(data, "postgres", "socket");
  if (join(inside, ".s.PGSQL.5432").length <= 100) return inside;
  const tag = createHash("sha256").update(data).digest("hex").slice(0, 10);
  return `/tmp/climbos-${process.getuid()}-${tag}`;
}

/**
 * A session on the app's database as the signed-in person: `q(sql, params)` runs one statement in its own
 * transaction with the role and claims the gateway uses (`set local role authenticated`, `request.jwt.claim.sub` and `request.jwt.claims`).
 */
export async function personSession(data, email) {
  const { default: pg } = await import("pg");
  const client = new pg.Client({ host: socketDir(data), port: 5432, database: "climbos", user: "climbos_owner" });
  await client.connect();
  const id = (await client.query("select id::text from auth.users where lower(email) = lower($1)", [email])).rows[0]?.id;
  if (!id) throw new Error(`No user ${email} in the app's database yet.`);
  const claims = JSON.stringify({ sub: id, email, role: "authenticated", aud: "authenticated" });
  const q = async (sql, params = []) => {
    await client.query("begin");
    try {
      await client.query("set local role authenticated");
      // As the app's database service does (src-tauri/src/db/mod.rs): the sub for auth.uid(), and the whole claims.
      await client.query("select set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true)", [id, claims]);
      const r = await client.query(sql, params);
      await client.query("commit");
      return r.rows;
    } catch (e) {
      await client.query("rollback").catch(() => {});
      throw e;
    }
  };
  return { q, userId: id, close: () => client.end() };
}

export async function seedWorkspace(s, companies, signals = 0) {
  const slug = "perf-check";
  const wsId = (await s.q("select public.create_workspace(ws_name => $1, ws_slug => $2) as id", ["Perf check", slug]))[0].id;
  const titles = ["Hiring a payroll manager", "Hiring two warehouse operatives", "Hiring a head of marketing", "Hiring a site manager", "Hiring a finance director"];
  for (let i = 0; i < companies; i += 500) {
    const rows = Array.from({ length: Math.min(500, companies - i) }, (_, j) => ({ workspace_id: wsId, name: `Company ${i + j}`, domain: `company-${i + j}.example`, city: ["London", "Leeds", "Austin", "Berlin"][(i + j) % 4], category: ["Accounting", "Dental", "Software", "Retail"][(i + j) % 4] }));
    const made = await s.q("insert into public.companies (workspace_id, name, domain, city, category) select (r->>'workspace_id')::uuid, r->>'name', r->>'domain', r->>'city', r->>'category' from jsonb_array_elements($1::jsonb) r returning id::text", [JSON.stringify(rows)]);
    const people = made.flatMap((c, k) => [0, 1].map((n) => ({ workspace_id: wsId, company_id: c.id, full_name: `Person ${i + k}-${n}`, email: `p${n}@company-${i + k}.example`, role: n ? "Head of Sales" : "Founder" })));
    await s.q("insert into public.contacts (workspace_id, company_id, full_name, email, role) select (r->>'workspace_id')::uuid, (r->>'company_id')::uuid, r->>'full_name', r->>'email', r->>'role' from jsonb_array_elements($1::jsonb) r", [JSON.stringify(people)]);
    if (signals > 0) {
      // Hiring signals through the app's own function (at most 5 per call).
      for (const [k, c] of made.entries()) {
        const list = Array.from({ length: signals }, (_, n) => ({ kind: "hiring", title: titles[(i + k + n) % titles.length], detail: { perf_check: true } }));
        await s.q("select public.record_company_signals(company => $1::uuid, signals => $2::jsonb)", [c.id, JSON.stringify(list)]);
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

/** Background work during the soak: a few new companies and a re-score of the workspace every minute. */
async function backgroundWork(s, wsId, round) {
  await s.q("insert into public.companies (workspace_id, name, domain) select $1::uuid, 'Soak ' || $2 || '-' || g, 'soak-' || $2 || '-' || g || '.example' from generate_series(0, 24) g", [wsId, String(round)]);
  await s.q("select public.enqueue_job(ws => $1::uuid, kind => 'rescore_companies', payload => '{}'::jsonb)", [wsId]);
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
  const cols = ["shell", "postgres", "engine", "interface", "duckdb", "webcontent", "webkit", "other"];
  const rows = [["idle", result.idle], ["after pages", result.pages], ["soak start", result.soak?.start], ["soak end", result.soak?.end]].filter(([, r]) => r);
  const present = cols.filter((c) => rows.some(([, r]) => r.parts[c]));
  const lines = [];
  lines.push(`climbOS perf check (${result.mode}${result.app ? `: ${result.app}` : ""})`);
  lines.push("");
  lines.push(`launch: first window ${result.launch.firstWindow ?? "–"} ms · database ready ${result.launch.engineAnswers ?? "–"} ms · interface ${result.launch.ready} ms`);
  if (result.interfaceUrl) lines.push(`interface: ${new URL(result.interfaceUrl).protocol}// · listening on ${result.listens?.length ? result.listens.join(", ") : "no TCP port"} · Node processes: ${result.nodeProcesses ?? 0}`);
  lines.push("");
  lines.push(["Memory (MB)".padEnd(12), ...present.map((c) => c.padStart(11)), "total".padStart(8)].join(""));
  for (const [name, r] of rows) lines.push([name.padEnd(12), ...present.map((c) => String(r.parts[c] ?? "–").padStart(11)), String(r.total).padStart(8)].join(""));
  // Several processes of one part: each one's private memory, plus what they share counted once (footprintGroup).
  const counts = (r) =>
    Object.entries(Object.groupBy(r?.processes ?? [], (p) => p.part))
      .filter(([, ps]) => ps.length > 1)
      .map(([k, ps]) => `${k} ${ps.length} processes: private ${ps.map((p) => p.privateMb ?? p.mb).join(" + ")} MB, shared once ${r.shared?.[k] ?? "–"} MB (each process's own footprint added up: ${r.summed?.[k] ?? "–"} MB)`);
  for (const [name, r] of rows) if (counts(r).length) lines.push(`(${name}: ${counts(r).join("; ")})`);
  if (result.soakNavigation) lines.push(`(soak: ${result.soakNavigation})`);
  if (result.soak?.growth) lines.push(["growth".padEnd(12), ...present.map((c) => String(result.soak.growth[c] ?? "–").padStart(11)), String(result.soak.growth.total).padStart(8)].join(""));
  const pg = result.soak;
  if (pg?.start?.summed?.postgres !== undefined) lines.push(`(soak postgres: shared memory once ${pg.start.shared.postgres} → ${pg.end.shared.postgres} MB; each process's own footprint added up ${pg.start.summed.postgres} → ${pg.end.summed.postgres} MB, the pre-1.5.00 reading)`);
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
  const medianOf = (rs, field, k) => {
    const xs = rs.map((r) => r[field]?.[k] ?? 0).sort((a, b) => a - b);
    return xs[Math.floor(xs.length / 2)] ?? 0;
  };
  const summary = (rs) => ({
    parts: Object.fromEntries(keys.map((k) => [k, median(rs, k)])),
    total: median(rs, "total"),
    summed: Object.fromEntries(keys.map((k) => [k, medianOf(rs, "summed", k)])),
    shared: Object.fromEntries(keys.map((k) => [k, medianOf(rs, "shared", k)])),
  });
  const start = summary(first);
  const finish = summary(last);
  const growth = Object.fromEntries([...keys, "total"].map((k) => [k, (k === "total" ? finish.total - start.total : finish.parts[k] - start.parts[k])]));
  return { minutes: opts.soak, samples: samples.map((x) => ({ s: Math.round((x.at - t0) / 1000), total: x.total, ...x.parts })), start, end: finish, growth };
}

/** A tour line that opens `path` inside the interface: a same-origin link click, which the window's router follows (desktop/shell/root.tsx). */
export function inAppVisit(path) {
  return `!js (() => { const a = document.createElement("a"); a.href = ${JSON.stringify(path)}; document.body.appendChild(a); a.click(); a.remove(); })()`;
}

/** The interface rather than the launch page: the bundle on the app's climbos:// scheme. */
export const isInterface = (url) => url.startsWith("climbos://");

/** TCP ports the app listens on (none: no local web server; an OAuth connection or the LAN server opens one). */
export function listening(pid) {
  const out = spawnSync("lsof", ["-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN", "-P", "-n", "-Fn"], { encoding: "utf8" }).stdout;
  return out.split("\n").filter((l) => l.startsWith("n")).map((l) => l.slice(1));
}

/** Node processes anywhere in the app's process tree (there must be none since 1.5.00). */
export function nodeProcesses(rootPid) {
  return readTree(rootPid, []).processes.filter((p) => p.part === "engine").length;
}

/** A built app: launches it on the scratch folder (the dev user is signed in), seeds the workspace into its database, then tours the pages in its window. */
async function runApp(opts, data) {
  const exe = join(opts.app, "Contents", "MacOS", "climbos-mac");
  const tour = join(data, "perf-tour.txt");
  writeFileSync(tour, "");
  const before = webkitNow();
  const t0 = Date.now();
  const child = spawn(exe, [], { env: scratchEnv(data, { CLIMBOS_PERF_NAV: tour }), stdio: ["ignore", "ignore", "pipe"], detached: true });
  if (opts.log) child.stderr.pipe(createWriteStream(opts.log, { flags: "a" }));
  const result = { mode: "app", app: opts.app, launch: {} };
  let log = "";
  const loads = [];
  createInterface({ input: child.stderr }).on("line", (line) => {
    log = `${log}${line}\n`.slice(-20000);
    const m = /^\[perf\] page_loaded (\d+) (\S+)/.exec(line);
    if (m) loads.push({ ms: Number(m[1]), url: m[2], at: Date.now() - t0 });
    if (/\[postgres\] ready in/.test(line) && result.launch.engineAnswers === undefined) result.launch.engineAnswers = Date.now() - t0;
  });
  // This app's WebKit processes, from launchd's list for the app (other apps' never count); if launchctl can't say,
  // the WebKit processes that started after launch, as before.
  const webkitPids = () => [...(webkitOf(child.pid) ?? new Set([...webkitNow()].filter((p) => !before.has(p))))];
  let s = null;
  try {
    const first = await waitFor("the first window", () => loads.find((l) => !isInterface(l.url)), 60_000, () => log);
    result.launch.firstWindow = first.ms;
    const ready = await waitFor("the interface in the window", () => loads.find((l) => isInterface(l.url)), 180_000, () => log);
    result.launch.ready = ready.at;
    result.interfaceUrl = ready.url;
    result.listens = listening(child.pid);
    // The workspace, straight into the app's database as the person signed in (no local server to call).
    s = await personSession(data, /<([^>]+)>/.exec(DEV_USER)[1]);
    const { wsId, slug } = await seedWorkspace(s, opts.companies, opts.signals);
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
    // reading doesn't fail a release.
    result.idle = await settle(child.pid, webkitPids, IDLE_READINGS, IDLE_GAP_MS);
    result.nodeProcesses = nodeProcesses(child.pid);
    for (let i = 0; i < opts.pages; i++) await tourRound(1500);
    await sleep(5000);
    result.pages = await settle(child.pid, webkitPids);
    if (opts.soak > 0) {
      writeFileSync(tour, `3000\n${(opts.spa ? pages.map(inAppVisit) : pages).join("\n")}\n`);
      result.soakNavigation = opts.spa ? "in-app" : "full page loads";
      result.soak = await soak(opts, child.pid, webkitPids, async (round) => {
        await backgroundWork(s, wsId, round).catch((err) => console.error(`  background work: ${err.message}`));
      });
      writeFileSync(tour, "");
    }
    return result;
  } finally {
    await s?.close().catch(() => {});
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
    const result = await runApp(opts, data);
    result.dataDir = opts.keep ? data : null;
    return result;
  } finally {
    if (!opts.keep) rmSync(data, { recursive: true, force: true });
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.app) throw new Error("Pass --app <climbOS.app> (a built app: pnpm --filter @climbos/mac build).");
  if (!existsSync(join(opts.app, "Contents", "MacOS", "climbos-mac"))) throw new Error(`${opts.app} isn't a climbOS app.`);
  if (realpathSync(opts.app) === "/Applications/climbOS.app") console.log("Measuring the installed app on a scratch folder (it runs as a separate copy; the running one is left alone).");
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
