#!/usr/bin/env node
// Opens every page of the desktop bundle in a built app, one after another, on a scratch data folder with a seeded
// workspace, and lists each page's load time and what the window reported (errors, pages missing from the bundle).
// The window's console reaches the app's log through /__climbos/client-log (apps/web/src/desktop/runtime/report.ts);
// the app's scripted tour (src-tauri/src/perf.rs, CLIMBOS_PERF_NAV) does the navigating. The pages come from the app's
// climbos:// scheme (no local web server, no Node: 1.5.00). The workspace is seeded straight into the app's PostgreSQL
// as the signed-in person (perf-check.mjs personSession).
//
// Then sign-in and sign-out: the app opens again on the same folder as a returning person (a stored Google identity,
// the sign-in service unreachable, so the launch check carries on offline, no dev user), shows the interface, and
// signs out as the account menu does (POST /__climbos/session/signout, then /__climbos/signed-out); the window must go
// back to the sign-in screen (tauri://localhost). --no-signout skips it.
//
//   node apps/mac/scripts/click-through.mjs --app <climbOS.app> [--companies 2000] [--pause 3000] [--keep] [--json FILE] [--no-signout]
//                                           [--act] [--only REGEX] [--ui DIR] [--shard I/N] [--shots DIR]
//
// --act: after the page loads, visit every page again and run click-probe.js in it: rule checks (native controls,
// title= tooltips, unnamed buttons, unlabelled fields, corners over 12px), sticky headers scrolled in light and dark
// (opaque, above the rows, not under the title-bar strip, no gap, an edge when stuck), every safe button pressed
// (what happened, and whether a wait over 0.5 s showed a progress bar) and every text field typed into. Prints a
// summary per problem kind; the full results go to --json. --only limits the pages (a regular expression on the
// path). --ui serves another desktop bundle (CLIMBOS_UI_ROOT), so a fresh `node scripts/build-web.mjs` can be checked
// on an existing app build without rebuilding the app. --shots DIR saves a screenshot of the window after each probed
// page (screencapture of the app's window; a window behind others captures blank, so keep it in front).
//
// Like perf-check.mjs it never touches /Applications/climbOS.app or the owner's data folder (scratch folder under the
// system's temporary folder, Google sign-in skipped, local network off, the relay on a closed port). Exits 1 when a page
// reported an error or wasn't in the bundle.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { DEV_USER, isInterface, personSession, scratchEnv, scratchFolder, seedWorkspace, waitFor } from "./perf-check.mjs";

const PLACEHOLDER_ID = "00000000-0000-4000-8000-000000000000";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The bundle's page patterns with their parameters filled in from the seeded workspace. */
export function pagesFrom(patterns, ids) {
  const out = [];
  for (const p of patterns) {
    if (p.includes("*")) continue;
    const parts = p.split("/");
    const filled = parts.map((seg, i) => {
      if (!seg.startsWith(":")) return seg;
      if (seg === ":slug") return ids.slug;
      const owner = parts[i - 1];
      if (owner === "companies") return ids.company ?? PLACEHOLDER_ID;
      if (owner === "contacts") return ids.contact ?? PLACEHOLDER_ID;
      if (owner === "workspaces") return ids.workspace ?? PLACEHOLDER_ID;
      if (owner === "campaigns") return ids.campaign ?? PLACEHOLDER_ID;
      return PLACEHOLDER_ID;
    });
    out.push(filled.join("/"));
  }
  return out;
}

/** Starts the app on `data` with `env`; its stderr lines go to `lines`. */
function launchApp(app, env, lines) {
  const child = spawn(join(app, "Contents", "MacOS", "climbos-mac"), [], { env, stdio: ["ignore", "ignore", "pipe"], detached: true });
  createInterface({ input: child.stderr }).on("line", (l) => lines.push(l));
  return child;
}

async function quit(child) {
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {}
  await sleep(6000);
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {}
}

/**
 * Sign-in as a returning person and Sign out (see the top). The identity names the seeded person; its session is
 * made up and the sign-in service is a closed port, so nothing leaves this Mac.
 */
export async function signInAndOut(app, data, tour, extraEnv = {}) {
  const [, name, email] = /^(.+?)\s*<([^>]+)>$/.exec(DEV_USER);
  writeFileSync(join(data, "identity.json"), JSON.stringify({ email, name, role: "owner", session: "click-through-session", signedInAt: new Date().toISOString() }), { mode: 0o600 });
  writeFileSync(tour, "");
  const env = scratchEnv(data, { CLIMBOS_PERF_TRACE: "1", CLIMBOS_PERF_NAV: tour, CLIMBOS_AUTH_URL: "http://127.0.0.1:9", ...extraEnv });
  delete env.CLIMBOS_DEV_USER;
  const lines = [];
  const child = launchApp(app, env, lines);
  const out = { signedIn: false, errorsReachLog: false, signedOut: false, interfaceUrl: null, launchPageUrl: null, log: lines };
  try {
    const shown = await waitFor("the interface as the returning person", () => readLog(lines).loads.find((l) => isInterface(l.url)), 180_000, () => lines.slice(-30).join("\n"));
    out.signedIn = true;
    out.interfaceUrl = shown.url;
    // An error in the window reaches the app's log (report.ts → /__climbos/client-log through the shell and the engine).
    const probe = `click-through probe ${Date.now()}`;
    writeFileSync(tour, `60000\n!js console.error(${JSON.stringify(probe)})\n`);
    await waitFor("the window's error in the log", () => readLog(lines).reports.some((r) => r.level === "error" && r.message.includes(probe)), 30_000, () => lines.slice(-30).join("\n"));
    writeFileSync(tour, "");
    out.errorsReachLog = true;
    await sleep(1000);
    const before = readLog(lines).loads.length;
    // What the account menu's Sign out does (apps/web/src/desktop/data/engine.ts signOutOfDesktop).
    const script = "fetch('/__climbos/session/signout',{method:'POST'}).finally(()=>location.assign('/__climbos/signed-out'))";
    writeFileSync(tour, `60000\n!js ${script}\n`);
    const back = await waitFor("the sign-in screen after Sign out", () => readLog(lines).loads.slice(before).find((l) => !isInterface(l.url)), 60_000, () => lines.slice(-30).join("\n"));
    writeFileSync(tour, "");
    out.signedOut = true;
    out.launchPageUrl = back.url;
  } catch (e) {
    out.error = e instanceof Error ? e.message.split("\n")[0] : String(e);
  } finally {
    await quit(child);
  }
  return out;
}

/** Window reports and page loads from the app's log lines, grouped by page. */
export function readLog(lines) {
  const loads = [];
  const reports = [];
  const probes = [];
  for (const line of lines) {
    const l = /^\[perf\] page_loaded (\d+) (\S+)/.exec(line);
    if (l) loads.push({ ms: Number(l[1]), url: l[2] });
    const w = /\[window\] (error|warn) (\S*): (.*)$/.exec(line);
    if (w) reports.push({ level: w[1], path: w[2], message: w[3] });
    const u = /\[window\] ux (\S*): (\w+)(?:\.(\d+) (\d+)\/(\d+) (.*)| (done)| press (.*))$/.exec(line);
    if (u) probes.push({ path: u[1], run: u[2], rec: u[3] ? Number(u[3]) : 0, i: u[4] ? Number(u[4]) : 0, n: u[5] ? Number(u[5]) : 0, part: u[6] ?? "", done: !!u[7], press: u[8] });
  }
  return { loads, reports, probes };
}


const PROBE = join(dirname(fileURLToPath(import.meta.url)), "click-probe.js");

/**
 * The probe as one tour line (the tour file is one entry per line). Minified to a single line rather than wrapped in
 * eval(), which the pages' Content Security Policy refuses.
 */
export async function probeLine(source = readFileSync(PROBE, "utf8")) {
  const { transform } = await import("esbuild");
  const { code } = await transform(source, { minify: true, target: "es2022", charset: "utf8", supported: { "template-literal": false } });
  const one = code.trim();
  if (one.includes("\n")) throw new Error("the minified probe still has a line break");
  return `!js ${one}`;
}

/**
 * The probe's result for `page` from its "[window] ux" lines: its records ("base", one "click" per press, "end"),
 * or, when `force` (the window reloaded or it went quiet), whatever arrived, with the press that was last announced.
 */
export function probeResult(probes, page, force = false, from = 0, reloaded = true) {
  // A page that redirects reports from where it landed: after the probe was started, any path counts.
  const mine = from ? probes.slice(from) : probes.filter((p) => p.path === page);
  const run = mine.at(-1)?.run;
  if (!run) return null;
  const ofRun = mine.filter((p) => p.run === run);
  const done = ofRun.some((p) => p.done);
  if (!done && !force) return null;
  const out = { page, clicks: [], rules: [], sticky: [], fields: [], errors: [], skipped: [] };
  const landed = ofRun.find((p) => p.path)?.path;
  if (landed && landed !== page) out.landedOn = landed;
  const recs = new Map();
  for (const p of ofRun) if (p.rec) recs.set(p.rec, [...(recs.get(p.rec) ?? []), p]);
  for (const [, parts] of [...recs].sort((a, b) => a[0] - b[0])) {
    if (parts.length < parts[0].n) continue;
    let r;
    try {
      r = JSON.parse(parts.sort((a, b) => a.i - b.i).map((p) => p.part).join(""));
    } catch {
      continue;
    }
    if (r.kind === "click") out.clicks.push(r);
    else Object.assign(out, r);
  }
  delete out.kind;
  if (!done) {
    const last = ofRun.filter((p) => p.press).at(-1)?.press;
    const pressedRecorded = !last || last.startsWith("field: ") || out.clicks.some((c) => c.name === last);
    // A new page load is a reload; a probe that only went quiet (a hidden window's timers barely run) is not.
    out.broken = last && !pressedRecorded ? `the window ${reloaded ? "reloaded" : "went quiet"} after pressing "${last}"` : "the probe stopped before it finished";
    if (last && !pressedRecorded) out.clicks.push(reloaded ? { name: last, result: "reloaded", reloaded: true } : { name: last, result: "stopped" });
  }
  return out;
}

/** The app's main window number (CoreGraphics), for screencapture -l. */
function windowNumber(pid) {
  const swift = `import CoreGraphics\nlet l = CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as! [[String: Any]]\nfor w in l where (w[kCGWindowOwnerPID as String] as? Int32) == ${pid} && (w[kCGWindowLayer as String] as? Int) == 0 && ((w[kCGWindowBounds as String] as? [String: Any])?["Width"] as? Double ?? 0) > 400 { print(w[kCGWindowNumber as String]!); break }`;
  try {
    return execFileSync("swift", ["-e", swift], { encoding: "utf8", timeout: 60_000 }).trim() || null;
  } catch {
    return null;
  }
}

/** Visits each page and runs the probe in it, one page at a time. */
async function actOnPages(lines, tour, pages, shots = null, pid = null) {
  const win = shots && pid ? windowNumber(pid) : null;
  const line = await probeLine();
  const results = [];
  for (const page of pages) {
    // Load the page first (it can take seconds on a busy Mac), then run the probe in it. Each tour entry is cleared as
    // soon as the app has acted on it, so the tour doesn't repeat it.
    const count = (prefix) => lines.filter((l) => l.startsWith(prefix)).length;
    const loadsBefore = readLog(lines).loads.length;
    const navs = count("[perf] navigate");
    writeFileSync(tour, `3000\n${page}\n`);
    try {
      await waitFor(`the tour to open ${page}`, () => count("[perf] navigate") > navs, 60_000);
    } finally {
      writeFileSync(tour, "");
    }
    await waitFor(`${page} to load`, () => readLog(lines).loads.slice(loadsBefore).some((l) => new URL(l.url).pathname === page), 60_000).catch(() => null);
    await sleep(1000);
    const evals = count("[perf] eval");
    const from = readLog(lines).probes.length;
    writeFileSync(tour, `3000\n${line}\n`);
    try {
      await waitFor(`the probe on ${page}`, () => count("[perf] eval") > evals, 60_000);
    } finally {
      writeFileSync(tour, "");
    }
    const start = Date.now();
    const loads0 = readLog(lines).loads.length;
    let r = null;
    let lastLine = Date.now();
    let seen = 0;
    while (!r && Date.now() - start < 300_000) {
      await sleep(500);
      const { probes, loads } = readLog(lines);
      const mine = probes.length - from;
      if (mine !== seen) [seen, lastLine] = [mine, Date.now()];
      r = from < probes.length ? probeResult(probes, page, false, from) : null;
      // A press that reloads the window (a new page load) or a probe that has gone quiet for 90 s ends the page.
      if (!r && (loads.length > loads0 || Date.now() - lastLine > 90_000)) {
        const reloaded = loads.length > loads0;
        await sleep(1500);
        r = probeResult(readLog(lines).probes, page, true, from, reloaded) ?? { page, broken: reloaded ? "the window reloaded before the probe reported" : "the probe never reported" };
      }
    }
    if (!r && process.env.CLICK_DEBUG) process.stderr.write(lines.filter((l) => /^\[(perf|window)\]/.test(l)).slice(-15).map((l) => l.slice(0, 300)).join("\n") + "\n");
    results.push(r ?? { page, broken: "the probe never reported" });
    if (win) {
      const file = join(shots, `${page.replace(/^\//, "").replace(/[/:]+/g, "_").replace(/_[0-9a-f-]{36}/g, "_id") || "root"}.png`);
      try {
        execFileSync("screencapture", ["-x", "-o", `-l${win}`, file]);
      } catch {}
    }
    process.stderr.write(`  probed ${page} ${r ? (r.broken ? "✗" : "✓") : "…timed out"}\n`);
  }
  return results;
}

/** One line per finding, grouped by kind, for the console. */
export function summariseActs(acts) {
  const kinds = new Map();
  const add = (kind, page, what) => {
    if (!kinds.has(kind)) kinds.set(kind, []);
    kinds.get(kind).push(`${page}: ${what}`);
  };
  for (const a of acts) {
    if (a.broken) add("probe failed", a.page, a.broken);
    if (a.timedOut) add("probe timed out", a.page, "after 100 s");
    for (const r of a.rules ?? []) add(`rule: ${r.rule}`, a.page, r.what);
    for (const s of a.sticky ?? []) for (const p of s.problems) add("sticky header", a.page, `${s.theme} ${s.what}: ${p}`);
    for (const c of a.clicks ?? []) {
      if (c.result === "nothing") add("button did nothing", a.page, c.name);
      if (c.reloaded) add("press reloaded the window", a.page, c.name);
      if (c.result === "stopped") add("probe went quiet after a press (window hidden or asleep; recheck)", a.page, c.name);
      if (c.progress === "no-progress") add("wait without progress", a.page, `${c.name} (${c.waitMs} ms)`);
      if (c.progress === "spinner-only") add("wait with only a spinner", a.page, `${c.name} (${c.waitMs} ms)`);
      // Behind other windows WebKit holds exit animations, so a closed layer can look open: listed apart.
      if (c.closesWithEscape === false) add(c.hidden ? "layer still shown after Escape (window was hidden; recheck)" : "layer doesn't close with Escape", a.page, c.dialog ?? c.name);
      if (c.stuck) add("back didn't return", a.page, `${c.name} → ${c.stuck}`);
      for (const e of c.errors ?? []) add("error after a click", a.page, `${c.name}: ${e}`);
    }
    for (const f of a.fields ?? []) {
      if (!f.accepted) add("field rejected typing", a.page, `${f.where} ${f.name}`);
      if (f.progress === "no-progress") add("wait without progress", a.page, `typing in ${f.name} (${f.waitMs} ms)`);
      for (const e of f.errors ?? []) add("error after typing", a.page, `${f.name}: ${e}`);
    }
    for (const e of a.errors ?? []) add("console error", a.page, e);
  }
  return kinds;
}

async function main() {
  const argv = process.argv.slice(2);
  const val = (n, d) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : d);
  const app = resolve(val("--app"));
  const companies = Number(val("--companies", 2000));
  const pause = Number(val("--pause", 3000));
  const data = scratchFolder();
  const ui = val("--ui", null) && resolve(val("--ui"));
  if (ui && !existsSync(join(ui, "index.html"))) throw new Error(`--ui ${ui} has no index.html`);
  const patterns = JSON.parse(readFileSync(join(ui ?? join(app, "Contents", "Resources", "dist-web", "apps", "web", "desktop"), "routes.json"), "utf8")).patterns;
  const extraEnv = ui ? { CLIMBOS_UI_ROOT: ui } : {};
  const only = val("--only", null) && new RegExp(val("--only"));
  let acts = [];
  const tour = join(data, "click-tour.txt");
  writeFileSync(tour, "");
  const lines = [];
  let child;
  // Stopping the check stops the app it started (it runs in its own process group).
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { try { process.kill(-child.pid, "SIGTERM"); } catch {} setTimeout(() => process.exit(130), 5000); });
  child = launchApp(app, scratchEnv(data, { CLIMBOS_PERF_TRACE: "1", CLIMBOS_PERF_NAV: tour, ...extraEnv }), lines);
  const results = [];
  let interfaceUrl = null;
  let ids;
  let pages = [];
  try {
    interfaceUrl = (await waitFor("the interface in the window", () => readLog(lines).loads.find((l) => isInterface(l.url)), 180_000, () => lines.slice(-30).join("\n"))).url;
    // A workspace with data, as the dev user the app signed in.
    const s = await personSession(data, /<([^>]+)>/.exec(DEV_USER)[1]);
    try {
      const { wsId, slug } = await seedWorkspace(s, companies, 2);
      const company = (await s.q("select id::text from public.companies where workspace_id = $1 limit 1", [wsId]))[0]?.id;
      const contact = (await s.q("select id::text from public.contacts where workspace_id = $1 limit 1", [wsId]))[0]?.id;
      ids = { slug, workspace: wsId, company, contact };
      if (argv.includes("--act")) {
        // A hand-picked list and a draft campaign, so their pages have something to press (nothing is approved or sent).
        await s.q("insert into public.lead_lists (workspace_id, name, kind) values ($1, 'Click-through list', 'static') on conflict do nothing", [wsId]);
        ids.campaign = (await s.q("select public.create_outreach_campaign($1::uuid, 'Click-through draft')::text as id", [wsId]))[0]?.id;
      }
    } finally {
      await s.close();
    }
    pages = pagesFrom(patterns, ids).filter((p) => !only || only.test(p));
    // --shard i/n: every n-th page from the i-th, so n copies of the check can share the pages.
    const shard = val("--shard", null)?.split("/").map(Number);
    if (shard) pages = pages.filter((_, k) => k % shard[1] === shard[0]);
    const before = readLog(lines).loads.length;
    writeFileSync(tour, `${pause}\n${pages.join("\n")}\n`);
    await waitFor("one round of every page", () => readLog(lines).loads.length >= before + pages.length, pages.length * (pause + 30_000), () => lines.slice(-30).join("\n"));
    writeFileSync(tour, "");
    await sleep(pause);
    const { loads, reports } = readLog(lines);
    for (const page of pages) {
      const load = loads.slice(before).find((l) => new URL(l.url).pathname === page);
      const mine = reports.filter((r) => r.path === page);
      results.push({ page, loadedAtMs: load?.ms ?? null, errors: mine.filter((r) => r.level === "error").map((r) => r.message), warnings: mine.filter((r) => r.level === "warn").map((r) => r.message) });
    }
    // Pages that move elsewhere (redirects) and the sign-in launcher are probed where they land.
    const shots = val("--shots", null) && resolve(val("--shots"));
    if (shots) mkdirSync(shots, { recursive: true });
    if (argv.includes("--act")) acts = await actOnPages(lines, tour, pages.filter((p) => !/^\/(onboarding|quick-add)$/.test(p)), shots, child.pid);
  } finally {
    await quit(child);
  }
  const bad = results.filter((r) => r.errors.length || r.warnings.length || r.loadedAtMs === null);
  // Whether anything started a local web server (nothing should).
  const localServer = lines.some((l) => /local server at http/.test(l));
  const signing = argv.includes("--no-signout") ? null : await signInAndOut(app, data, tour, extraEnv);
  for (const r of results) console.log(`${r.errors.length || r.warnings.length ? "✗" : "✓"} ${r.page}${r.loadedAtMs === null ? " (no page load seen)" : ""}`);
  for (const r of bad) for (const m of [...r.errors, ...r.warnings]) console.log(`    ${r.page}: ${m}`);
  console.log(`\n${results.length - bad.length} of ${results.length} pages clean.`);
  console.log(`Interface: ${interfaceUrl ? new URL(interfaceUrl).protocol : "–"}// · local web server: ${localServer ? "started" : "none"}`);
  if (signing) console.log(`Sign-in as a returning person: ${signing.signedIn ? `✓ (${signing.interfaceUrl})` : "✗"} · window errors in the log: ${signing.errorsReachLog ? "✓" : "✗"} · Sign out: ${signing.signedOut ? `✓ (back to ${signing.launchPageUrl})` : "✗"}${signing.error ? ` · ${signing.error}` : ""}`);
  let actProblems = 0;
  if (argv.includes("--act")) {
    const kinds = summariseActs(acts);
    const pressed = acts.reduce((n, a) => n + (a.clicks?.length ?? 0), 0);
    const typed = acts.reduce((n, a) => n + (a.fields?.length ?? 0), 0);
    console.log(`\nPressed ${pressed} buttons and typed into ${typed} fields on ${acts.length} pages.`);
    for (const [kind, items] of kinds) {
      console.log(`\n${kind} (${items.length})`);
      for (const i of items.slice(0, 40)) console.log(`    ${i}`);
      if (items.length > 40) console.log(`    … ${items.length - 40} more in --json`);
    }
    actProblems = [...kinds.entries()].filter(([k]) => !/spinner|console error|recheck/.test(k)).reduce((n, [, v]) => n + v.length, 0);
  }
  const outFile = val("--json", null);
  if (outFile) writeFileSync(outFile, JSON.stringify({ ids, results, acts, interfaceUrl, localServer, signing: signing && { ...signing, log: signing.log.filter((l) => !l.startsWith("[jobs]")).slice(-200) }, appLog: lines.filter((l) => !l.startsWith("[jobs]")).slice(-400) }, null, 1));
  if (!argv.includes("--keep")) rmSync(data, { recursive: true, force: true });
  process.exit(bad.length || actProblems || (signing && !(signing.signedIn && signing.errorsReachLog && signing.signedOut)) ? 1 : 0);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch((e) => {
  console.error(e);
  process.exit(1);
});
