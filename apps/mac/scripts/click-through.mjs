#!/usr/bin/env node
// Opens every page of the desktop bundle in a built app, one after another, on a scratch data folder with a seeded
// workspace, and lists each page's load time and what the window reported (errors, pages missing from the bundle).
// The window's console reaches the app's log through /__climbos/client-log (apps/web/src/desktop/runtime/report.ts);
// the shell's scripted tour (src-tauri/src/perf.rs, CLIMBOS_PERF_NAV) does the navigating. In window mode the pages
// come from the shell's climbos:// scheme (no local web server, stage 5); with CLIMBOS_RUNTIME=node from 127.0.0.1.
//
// Then sign-in and sign-out: the app opens again on the same folder as a returning person (a stored Google identity,
// the sign-in service unreachable, so the launch check carries on offline, no dev user), shows the interface, and
// signs out as the account menu does (POST /__climbos/session/signout, then /__climbos/signed-out); the window must go
// back to the sign-in screen (tauri://localhost). --no-signout skips it.
//
//   node apps/mac/scripts/click-through.mjs --app <climbOS.app> [--companies 2000] [--pause 3000] [--keep] [--json FILE] [--no-signout]
//
// Like perf-check.mjs it never touches /Applications/climbOS.app or the owner's data folder (scratch folder under the
// system's temporary folder, Google sign-in skipped, local network off, the relay on a closed port). Exits 1 when a page
// reported an error or wasn't in the bundle.
import { spawn } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DEV_USER, ENGINE_NODE_FLAGS, isInterface, rest, scratchEnv, scratchFolder, seedWorkspace, signIn, startEngine, stopGroup, waitFor } from "./perf-check.mjs";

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
export async function signInAndOut(app, data, tour) {
  const [, name, email] = /^(.+?)\s*<([^>]+)>$/.exec(DEV_USER);
  writeFileSync(join(data, "identity.json"), JSON.stringify({ email, name, role: "owner", session: "click-through-session", signedInAt: new Date().toISOString() }), { mode: 0o600 });
  writeFileSync(tour, "");
  const env = scratchEnv(data, { CLIMBOS_PERF_TRACE: "1", CLIMBOS_PERF_NAV: tour, CLIMBOS_AUTH_URL: "http://127.0.0.1:9" });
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
  for (const line of lines) {
    const l = /^\[perf\] page_loaded (\d+) (\S+)/.exec(line);
    if (l) loads.push({ ms: Number(l[1]), url: l[2] });
    const w = /\[window\] (error|warn) (\S*): (.*)$/.exec(line);
    if (w) reports.push({ level: w[1], path: w[2], message: w[3] });
  }
  return { loads, reports };
}

async function main() {
  const argv = process.argv.slice(2);
  const val = (n, d) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : d);
  const app = resolve(val("--app"));
  const companies = Number(val("--companies", 2000));
  const pause = Number(val("--pause", 3000));
  const data = scratchFolder();
  const mac = resolve(new URL("..", import.meta.url).pathname);
  console.log(`Scratch data folder: ${data}`);
  const opts = { engine: join(mac, "dist-engine", "main.mjs"), nodeFlags: ENGINE_NODE_FLAGS };

  // A workspace with data, made by the engine on its own (the 1.1 engine; the app then opens it in the window).
  const seed = startEngine(data, scratchEnv(data, { CLIMBOS_PERF_TRACE: "0" }), opts);
  let ids;
  try {
    const baseUrl = await waitFor("the engine's local server", () => /local server at (http:\/\/127\.0\.0\.1:\d+)/.exec(seed.log())?.[1], 120_000, seed.log);
    await waitFor("ready", () => seed.events.some((x) => x.event === "ready"), 180_000, seed.log);
    const s = await signIn(baseUrl, await seed.call("launch.url", { next: "/app" }));
    const { wsId, slug } = await seedWorkspace(s, companies, 2);
    const company = (await rest(s, "GET", `/rest/v1/companies?select=id&workspace_id=eq.${wsId}&limit=1`))[0]?.id;
    const contact = (await rest(s, "GET", `/rest/v1/contacts?select=id&workspace_id=eq.${wsId}&limit=1`))[0]?.id;
    ids = { slug, workspace: wsId, company, contact };
  } finally {
    await seed.call("shutdown").catch(() => {});
    await sleep(3000);
    stopGroup(seed.child.pid);
  }

  const patterns = JSON.parse(readFileSync(join(app, "Contents", "Resources", "dist-web", "apps", "web", "desktop", "routes.json"), "utf8")).patterns;
  const pages = pagesFrom(patterns, ids);
  const tour = join(data, "click-tour.txt");
  writeFileSync(tour, "");
  const lines = [];
  const child = launchApp(app, scratchEnv(data, { CLIMBOS_PERF_TRACE: "1", CLIMBOS_PERF_NAV: tour }), lines);
  const results = [];
  let interfaceUrl = null;
  try {
    interfaceUrl = (await waitFor("the interface in the window", () => readLog(lines).loads.find((l) => isInterface(l.url)), 180_000, () => lines.slice(-30).join("\n"))).url;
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
  } finally {
    await quit(child);
  }
  const bad = results.filter((r) => r.errors.length || r.warnings.length || r.loadedAtMs === null);
  // Whether the engine started a local web server (it shouldn't in window mode with the bundle).
  const localServer = lines.some((l) => /local server at http/.test(l));
  const signing = argv.includes("--no-signout") ? null : await signInAndOut(app, data, tour);
  for (const r of results) console.log(`${r.errors.length || r.warnings.length ? "✗" : "✓"} ${r.page}${r.loadedAtMs === null ? " (no page load seen)" : ""}`);
  for (const r of bad) for (const m of [...r.errors, ...r.warnings]) console.log(`    ${r.page}: ${m}`);
  console.log(`\n${results.length - bad.length} of ${results.length} pages clean.`);
  console.log(`Interface: ${interfaceUrl ? new URL(interfaceUrl).protocol : "–"}// · local web server: ${localServer ? "started" : "none"}`);
  if (signing) console.log(`Sign-in as a returning person: ${signing.signedIn ? `✓ (${signing.interfaceUrl})` : "✗"} · window errors in the log: ${signing.errorsReachLog ? "✓" : "✗"} · Sign out: ${signing.signedOut ? `✓ (back to ${signing.launchPageUrl})` : "✗"}${signing.error ? ` · ${signing.error}` : ""}`);
  const outFile = val("--json", null);
  if (outFile) writeFileSync(outFile, JSON.stringify({ ids, results, interfaceUrl, localServer, signing: signing && { ...signing, log: signing.log.filter((l) => !l.startsWith("[jobs]")).slice(-200) }, appLog: lines.filter((l) => !l.startsWith("[jobs]")).slice(-400) }, null, 1));
  if (!argv.includes("--keep")) rmSync(data, { recursive: true, force: true });
  process.exit(bad.length || (signing && !(signing.signedIn && signing.errorsReachLog && signing.signedOut)) ? 1 : 0);
}

if (process.argv[1] === new URL(import.meta.url).pathname) main().catch((e) => {
  console.error(e);
  process.exit(1);
});
