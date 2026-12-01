#!/usr/bin/env node
// Launch check for stage 3 (docs/mac-architecture-plan.md): two scratch copies of the built app with
// CLIMBOS_RUNTIME=window (the background window owns the database), on one team, syncing through a local relay
// (`pnpm --filter @climbos/relay dev`) and, unless --no-lan, the local network. Checks the data path, a sync round
// trip both ways, and job runs. The interface itself is on the shell's climbos:// scheme with no local web server
// (stage 5); this check drives the data over HTTP with the secret key, so it asks the engine for its local server
// too (CLIMBOS_LOCAL_SERVER=1, for checks only), which forwards every Supabase call to the window as before.
//
//   node scripts/window-check.mjs [path/to/climbOS.app/Contents/MacOS/climbos-mac] [--no-lan] [--keep] [--a-engine]
// --a-engine runs A on the Node engine (the default, 1.0's way) and B in window mode, to check they sync together.
//
// Never touches the installed app or its data folder: everything runs on fresh folders under the system temp dir.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const bin = args.find((a) => !a.startsWith("--")) ?? "src-tauri/target/release/bundle/macos/climbOS Dev.app/Contents/MacOS/climbos-mac";
const lan = !args.includes("--no-lan");
const relay = process.env.CLIMBOS_RELAY_URL ?? "http://127.0.0.1:8787";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "  ok " : "FAIL "} ${name}${detail ? ` · ${detail}` : ""}`);
};

const aEngine = args.includes("--a-engine");
function launch(name, dir, runtime = "window") {
  const log = [];
  const child = spawn(bin, [], {
    env: {
      ...process.env,
      ...(runtime === "window" ? { CLIMBOS_RUNTIME: "window", CLIMBOS_LOCAL_SERVER: "1" } : { CLIMBOS_RUNTIME: "node" }),
      CLIMBOS_DATA_DIR: dir,
      CLIMBOS_UPDATES: "off",
      CLIMBOS_DEV_USER: `${name} <${name.toLowerCase()}@example.com>`,
      CLIMBOS_DEV_TEAM: "start",
      CLIMBOS_RELAY_URL: relay,
      ...(lan ? {} : { CLIMBOS_LAN: "off" }),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const take = (b) => {
    for (const line of b.toString().split("\n")) if (line.trim()) log.push(line);
  };
  child.stdout.on("data", take);
  child.stderr.on("data", take);
  return { name, dir, child, log, baseUrl: () => log.map((l) => /local server at (\S+)/.exec(l)?.[1]).find(Boolean) ?? null, scheme: () => log.some((l) => /interface on climbos:\/\/localhost/.test(l)) };
}

async function until(what, fn, ms = 120_000) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await sleep(500);
  }
}

const keys = (dir) => JSON.parse(readFileSync(join(dir, "local-keys.json"), "utf8"));
async function rest(app, method, path, body) {
  const k = keys(app.dir);
  const r = await fetch(`${app.baseUrl()}${path}`, {
    method,
    headers: { apikey: k.secretKey, authorization: `Bearer ${k.secretKey}`, "content-type": "application/json", prefer: "return=representation" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
}

const a = launch("Ana", mkdtempSync(join(tmpdir(), "climbos-window-a-")), aEngine ? "engine" : "window");
const stop = async () => {
  for (const app of [a, b]) app?.child.kill("SIGTERM");
  await sleep(1500);
};
let b = null;
try {
  await until("Ana's local server", async () => a.baseUrl());
  check(aEngine ? "A (Node engine): local server up" : "A: window runtime opened the database", true, a.baseUrl());
  const t0 = Date.now();
  if (aEngine) await until("Ana's interface", async () => (await fetch(`${a.baseUrl()}/api/health`)).ok, 90_000);
  else await until("Ana's interface on climbos://", async () => a.scheme(), 90_000);
  check(aEngine ? "A: interface answers through the local server" : "A: the shell serves the interface on climbos://", true, `${Math.round((Date.now() - t0) / 1000)} s`);

  // B joins A's team: the same team.json (with its own device id) before its first launch, as a Google sign-in would bring.
  const bDir = mkdtempSync(join(tmpdir(), "climbos-window-b-"));
  const team = JSON.parse(readFileSync(join(a.dir, "team.json"), "utf8"));
  writeFileSync(join(bDir, "team.json"), JSON.stringify({ ...team, deviceId: "b0b0b0b0b0b0b0b0" }), { mode: 0o600 });
  b = launch("Ben", bDir);
  await until("Ben's local server", async () => b.baseUrl());
  check("B: started on the same team", true, b.baseUrl());

  // Data through the window: a workspace written on A.
  const slug = `check-${Date.now()}`;
  const owner = await until("Ana's profile", async () => (await rest(a, "GET", "/rest/v1/profiles?select=id&limit=1")).body?.[0]?.id, 30_000);
  const made = await rest(a, "POST", "/rest/v1/workspaces", { name: "Window check", slug, created_by: owner });
  check("A: insert through the local server and the window's gateway", made.status === 201, `status ${made.status}`);
  const read = await rest(a, "GET", `/rest/v1/workspaces?slug=eq.${slug}&select=id,name`);
  check("A: read it back", read.body?.length === 1, JSON.stringify(read.body));
  const id = read.body?.[0]?.id;

  const t1 = Date.now();
  await until("the workspace on B", async () => (await rest(b, "GET", `/rest/v1/workspaces?id=eq.${id}&select=name`)).body?.length === 1, 60_000);
  check("sync A → B", true, `${((Date.now() - t1) / 1000).toFixed(1)} s`);
  const renamed = await rest(b, "PATCH", `/rest/v1/workspaces?id=eq.${id}`, { name: "Renamed on B" });
  check("B: update", renamed.status === 200, `status ${renamed.status}`);
  const t2 = Date.now();
  await until("the rename on A", async () => (await rest(a, "GET", `/rest/v1/workspaces?id=eq.${id}&select=name`)).body?.[0]?.name === "Renamed on B", 60_000);
  check("sync B → A", true, `${((Date.now() - t2) / 1000).toFixed(1)} s`);

  // Jobs: the window's queue runs its own tasks and asks the engine for the worker's (cron each minute on the sending Mac).
  if (aEngine) throw Object.assign(new Error("done"), { done: true });
  await until("a job run", async () => a.log.some((l) => /\[window log\] \[jobs\] job done/.test(l)), 150_000);
  const done = a.log.filter((l) => /\[window log\] \[jobs\] job done/.test(l)).map((l) => /"task":"([^"]+)"/.exec(l)?.[1]);
  check("A: jobs ran from the window's queue", done.length > 0, [...new Set(done)].join(", "));
  const engineJob = await until("a job the engine ran for the window", async () => {
    const tasks = a.log.filter((l) => /\[window log\] \[jobs\] job done/.test(l)).map((l) => /"task":"([^"]+)"/.exec(l)?.[1]);
    return tasks.find((t) => t && !["sweep_job_requests", "worker_cleanup"].includes(t));
  }, 150_000).catch(() => null);
  check("A: a worker task ran in the engine for the window", Boolean(engineJob), engineJob ?? "none in time");
} catch (e) {
  if (!e?.done) check("window check", false, e instanceof Error ? e.message : String(e));
} finally {
  const out = join(tmpdir(), `climbos-window-check-${Date.now()}.log`);
  writeFileSync(out, [`# A ${a.dir}`, ...a.log, `# B ${b?.dir ?? ""}`, ...(b?.log ?? [])].join("\n"));
  console.log(`logs: ${out}`);
  if (!args.includes("--keep")) await stop();
  if (existsSync(join(a.dir, "window-runtime.json"))) console.log(`A data: ${a.dir}`);
  process.exitCode = results.every((r) => r.ok) ? 0 : 1;
}
