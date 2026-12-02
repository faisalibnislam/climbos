// Local compute on the engine side (compute/): each Mac's pause and caps (who
// may change what, the team's defaults), how they reach the shell's idle
// monitor and travel to teammates through sync, the stop events phase 2 will
// hang off, and the capability report that is written only when it changes.
import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import type { ShellClient, ShellEvent } from "../shell";
import { applyChanges, changesSince, installSync } from "../sync/store";
import { computeApi, type ComputeApiDeps } from "./api";
import { LocalCompute, reportOf, type ShellCapability, type ShellStatus } from "./capability";
import { allControls, BUILT_IN, setControls, TEAM_DEFAULTS_ID, type Query } from "./controls";
import { emptyDatabase } from "../../../../../tests/db";

const MAC_A = "aaaaaaaa00000001";
const MAC_B = "bbbbbbbb00000002";

const status = (over: Partial<ShellStatus> = {}): ShellStatus => ({
  mayWork: false,
  reasons: ["settling"],
  calmSecs: 10,
  reading: { hidIdleMs: 10_000, power: "ac", batteryPercent: 90, lowPower: false, thermal: "nominal", network: { known: true, online: true, expensive: false, constrained: false }, lidClosed: false },
  controls: { paused: false, idleSecs: 180 },
  monitor: { samples: 5, cpuUs: 300, cpuShare: 0.00003, avgSampleUs: 60, intervalMs: 2000, runningSecs: 10 },
  ...over,
});

function fakeShell(cap: Partial<ShellCapability> = {}) {
  const calls: { command: string; params: unknown }[] = [];
  const listeners = new Map<string, Set<(e: ShellEvent) => void>>();
  let paused = false;
  const shell: ShellClient = {
    available: true,
    async request<T>(command: string, params: unknown = {}) {
      calls.push({ command, params });
      if (command === "compute.configure") paused = (params as { paused: boolean }).paused;
      const s = status({ controls: { paused, idleSecs: 180 }, reasons: paused ? ["paused", "settling"] : ["settling"] });
      if (command === "compute.capability")
        return { status: s, memory: { tier: "16gb", total: 16 * 2 ** 30, available: 8 * 2 ** 30, pressure: "normal" }, diskFree: 123 * 2 ** 30, port25: { ok: true, host: "mx.test", banner: "220 hi", error: null, at: 1 }, cores: 10, ...cap } as T;
      return s as T;
    },
    on(topic, handler) {
      if (!listeners.has(topic)) listeners.set(topic, new Set());
      listeners.get(topic)!.add(handler);
      return () => void listeners.get(topic)!.delete(handler);
    },
    handlers: {},
    close() {},
  };
  const emit = (e: ShellEvent) => listeners.get(e.topic)?.forEach((fn) => fn(e));
  return { shell, calls, emit };
}

async function mac(deviceId: string) {
  const db = await emptyDatabase();
  await installSync(db, deviceId);
  await db.query("insert into climbos_team.devices (device_id, name, is_sender) values ($1, 'Mac A', true), ($2, 'Mac B', false)", [MAC_A, MAC_B]);
  const query: Query = (text, params) => db.query(text, params) as never;
  return { db, query };
}

describe("per-Mac controls", () => {
  let query: Query;
  beforeEach(async () => ({ query } = await mac(MAC_A)));

  it("start from the built-in defaults, then the team's, then the Mac's own", async () => {
    expect((await allControls(query, [MAC_A]))[MAC_A]).toMatchObject({ ...BUILT_IN, own: {} });
    const admin = { thisDevice: MAC_A, isAdmin: true, email: "owner@example.test" };
    await setControls(query, TEAM_DEFAULTS_ID, { cpuShare: 30, hoursPerDay: 6 }, admin);
    await setControls(query, MAC_B, { cpuShare: 80 }, admin);
    const c = await allControls(query, [MAC_A, MAC_B]);
    expect(c[MAC_A]).toMatchObject({ cpuShare: 30, hoursPerDay: 6, bandwidthMbPerDay: BUILT_IN.bandwidthMbPerDay, own: {} });
    expect(c[MAC_B]).toMatchObject({ cpuShare: 80, hoursPerDay: 6, own: { cpuShare: 80 }, updatedBy: "owner@example.test" });
    // Null goes back to the team's default; the team switch pauses every Mac.
    await setControls(query, MAC_B, { cpuShare: null }, admin);
    await setControls(query, TEAM_DEFAULTS_ID, { paused: true }, admin);
    const after = await allControls(query, [MAC_A, MAC_B]);
    expect(after[MAC_B]).toMatchObject({ cpuShare: 30, paused: true, teamPaused: true });
    expect(after[MAC_A]!.paused).toBe(true);
  });

  it("the person on a Mac changes their own; Owners and Admins change any, and the team's defaults", async () => {
    const member = { thisDevice: MAC_A, isAdmin: false, email: "member@example.test" };
    expect(await setControls(query, MAC_A, { paused: true }, member)).toMatchObject({ ok: true, controls: { paused: true } });
    expect(await setControls(query, MAC_B, { paused: true }, member)).toMatchObject({ ok: false, status: 403 });
    expect(await setControls(query, TEAM_DEFAULTS_ID, { cpuShare: 20 }, member)).toMatchObject({ ok: false, status: 403, message: expect.stringMatching(/Owners and Admins/) });
    expect(await setControls(query, MAC_B, { paused: true }, { ...member, isAdmin: true })).toMatchObject({ ok: true });
    expect(await setControls(query, MAC_A, { cpuShare: 2 }, member)).toMatchObject({ ok: false, status: 400, message: "The CPU share must be between 5 and 100." });
    expect(await setControls(query, MAC_A, { bandwidthMbPerDay: -1 }, member)).toMatchObject({ ok: false, status: 400 });
    expect(await setControls(query, "cccccccc00000003", { paused: true }, { ...member, isAdmin: true })).toMatchObject({ ok: false, status: 404 });
  });

  it("travel to teammates through sync, like the devices list", async () => {
    const a = await mac(MAC_A);
    const b = await mac(MAC_B);
    await setControls(a.query, MAC_B, { paused: true, hoursPerDay: 4 }, { thisDevice: MAC_A, isAdmin: true, email: "owner@example.test" });
    const { changes } = await changesSince(a.db, {});
    const ours = changes.filter((c) => c.tbl === "climbos_team.device_controls");
    expect(ours).toHaveLength(1);
    await applyChanges(b.db, changes);
    expect((await allControls(b.query, [MAC_B]))[MAC_B]).toMatchObject({ paused: true, hoursPerDay: 4 });
  });
});

describe("this Mac and the shell", () => {
  it("sends its pause to the idle monitor, follows start and stop, and reports capabilities only when they change", async () => {
    const { db, query } = await mac(MAC_A);
    const { shell, calls, emit } = fakeShell();
    let models = ["e5-small"];
    const compute = new LocalCompute({ shell, query, deviceId: () => MAC_A, dataDir: "/tmp/data", models: async () => models });
    await compute.start();
    expect(calls.filter((c) => c.command === "compute.configure").map((c) => c.params)).toEqual([{ paused: false, idleSecs: 180 }]);
    expect(calls.find((c) => c.command === "compute.capability")?.params).toEqual({ dataDir: "/tmp/data", testPort25: true });
    const [row] = (await db.query<{ report: unknown }>("select report from climbos_team.device_capabilities where device_id = $1", [MAC_A])).rows;
    expect(row!.report).toEqual({ tier: "16gb", memoryGb: 16, cores: 10, models: ["e5-small"], diskFreeGb: 120, port25: { ok: true, at: 1 } });

    // Start and stop events from the shell.
    const stops: string[][] = [];
    compute.onStop((r) => stops.push(r));
    emit({ topic: "compute", kind: "start", reasons: [] });
    expect(compute.mayWork()).toBe(true);
    emit({ topic: "compute", kind: "stop", reasons: ["in_use"] });
    expect(compute.mayWork()).toBe(false);
    expect(stops).toEqual([["in_use"]]);

    // The capability row is written again only when the report changes.
    const writes = async () => (await db.query<{ n: number }>("select count(*)::int as n from climbos_sync.changes where tbl = 'climbos_team.device_capabilities'")).rows[0]!.n;
    expect(await writes()).toBe(1);
    await compute.refreshReport();
    expect(await writes()).toBe(1);
    models = ["e5-small", "gliner"];
    await compute.refreshReport();
    expect(await writes()).toBe(2);

    // Pausing this Mac from Admin › Devices reaches the shell at once.
    const deps: ComputeApiDeps = { compute, budget: null, query, thisDevice: () => MAC_A, isAdmin: async () => false, email: () => "member@example.test" };
    const out = await computeApi("POST", "/__climbos/devices/compute", { deviceId: MAC_A, paused: true }, deps);
    expect(out).toMatchObject({ status: 200, body: { ok: true, controls: { paused: true } } });
    expect(calls.filter((c) => c.command === "compute.configure").at(-1)?.params).toEqual({ paused: true, idleSecs: 180 });
    const view = await computeApi("GET", "/__climbos/devices/compute", null, deps);
    expect(view?.body).toMatchObject({
      thisDevice: MAC_A,
      canManage: false,
      devices: [
        { deviceId: MAC_A, controls: { paused: true }, capability: { tier: "16gb" } },
        { deviceId: MAC_B, controls: { paused: false }, capability: null },
      ],
      live: { reasonText: ["Paused", "Waiting for 3 quiet minutes"] },
      budget: null,
    });
    expect(await computeApi("POST", "/__climbos/devices/compute", { deviceId: MAC_B, paused: true }, deps)).toMatchObject({ status: 403 });
    expect(await computeApi("GET", "/__climbos/devices", null, deps)).toBeNull();
    compute.stop();
  });

  it("never works without the shell", async () => {
    const { query } = await mac(MAC_A);
    const compute = new LocalCompute({ shell: { ...fakeShell().shell, available: false }, query, deviceId: () => MAC_A, dataDir: "/tmp", models: async () => [] });
    await compute.start();
    expect(compute.mayWork()).toBe(false);
    expect(await compute.live()).toBeNull();
  });

  it("rounds free disk so small changes don't rewrite the report", () => {
    const cap = { status: status(), memory: { tier: "8gb" as const, total: 8 * 2 ** 30, available: 0, pressure: "normal" }, diskFree: 64.9 * 2 ** 30, port25: null, cores: 8 };
    expect(reportOf(cap, []).diskFreeGb).toBe(60);
    expect(reportOf({ ...cap, diskFree: 61 * 2 ** 30 }, []).diskFreeGb).toBe(60);
  });
});
