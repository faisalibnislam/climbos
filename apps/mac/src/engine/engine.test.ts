import { spawn } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { MAX_RETRY_MS, retryDelayMs } from "./backoff";
import { LATEST_SCHEMA_VERSION, openWorkspaceDb } from "./db";
import { HelperRegistry } from "./helpers";
import type { SyncState } from "./protocol";
import { serveRpc } from "./rpc";
import { SyncController, type SyncTransport } from "./sync";

describe("retry waits", () => {
  it("doubles from 1 s and caps at 60 s", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8].map((a) => retryDelayMs(a, 0.5))).toEqual([1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000]);
  });

  it("adds at most 20% jitter and never exceeds the cap", () => {
    expect(retryDelayMs(1, 0)).toBe(800);
    expect(retryDelayMs(1, 0.999999)).toBe(1200);
    expect(retryDelayMs(10, 0.999999)).toBe(MAX_RETRY_MS);
  });
});

describe("workspace database", () => {
  it("migrates, stores meta and counts pending and refused changes", () => {
    const ws = openWorkspaceDb(":memory:");
    const v = ws.db.prepare("select max(version) as v from schema_version").get() as { v: number };
    expect(v.v).toBe(LATEST_SCHEMA_VERSION);
    ws.setMeta("device", "mac-1");
    ws.setMeta("device", "mac-2");
    expect(ws.getMeta("device")).toBe("mac-2");
    const add = ws.db.prepare("insert into outbox (idempotency_key, kind, payload, created_at, rejected_reason) values (?, 'note', '{}', 0, ?)");
    add.run("a", null);
    add.run("b", null);
    add.run("c", "Only owners can approve spend");
    expect(ws.pendingChanges()).toBe(2);
    expect(ws.rejectedChanges()).toBe(1);
    expect(() => add.run("a", null)).toThrow();
    ws.close();
  });
});

function controller(transport: SyncTransport | null, pending = 3) {
  const timers: { fn: () => void; ms: number }[] = [];
  const states: SyncState[] = [];
  const c = new SyncController({
    transport,
    pendingChanges: () => pending,
    now: () => 1_000,
    random: () => 0.5,
    setTimer: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    },
    clearTimer: () => {},
  });
  c.onChange((s) => states.push(s));
  return { c, timers, states, setPending: (n: number) => (pending = n) };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("sync controller", () => {
  it("says changes are saved on this Mac while no sync service is set up", () => {
    const { c } = controller(null, 4);
    c.start();
    expect(c.current).toEqual({ kind: "not_set_up", pending: 4 });
  });

  it("shows Synced only once nothing is pending", async () => {
    const t = controller({ syncOnce: async (report) => report(3, 3) }, 0);
    t.c.start();
    await flush();
    expect(t.states.map((s) => s.kind)).toEqual(["syncing", "synced"]);
  });

  it("doesn't claim Synced while changes are still waiting", async () => {
    const t = controller({ syncOnce: async () => {} }, 2);
    t.c.start();
    await flush();
    expect(t.c.current).toEqual({ kind: "offline", pending: 2 });
  });

  it("retries with growing waits, keeps pending changes, and Retry now skips the wait", async () => {
    let fail = true;
    const t = controller({
      syncOnce: async () => {
        if (fail) throw new Error("Can't reach climbOS");
      },
    });
    t.c.start();
    await flush();
    expect(t.c.current).toMatchObject({ kind: "retrying", attempt: 1, pending: 3, nextAt: 2_000, lastError: "Can't reach climbOS" });
    t.timers[0]!.fn();
    await flush();
    expect(t.c.current).toMatchObject({ kind: "retrying", attempt: 2, nextAt: 3_000 });
    fail = false;
    t.setPending(0);
    t.c.retryNow();
    await flush();
    expect(t.c.current.kind).toBe("synced");
  });
});

describe("engine messages", () => {
  it("answers requests by id, reports unknown methods and stops when the app closes the pipe", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let closed = false;
    serveRpc(input, output, { ping: () => "pong", fail: () => { throw new Error("nope"); } }, () => (closed = true));
    const lines: string[] = [];
    output.on("data", (b: Buffer) => lines.push(...b.toString().trim().split("\n")));
    input.write('{"id":1,"method":"ping"}\n{"id":2,"method":"nope"}\n{"id":3,"method":"fail"}\nnot json\n');
    await new Promise((r) => setTimeout(r, 20));
    // Handlers may finish in any order; the app matches replies by id.
    expect(lines.map((l) => JSON.parse(l))).toEqual(
      expect.arrayContaining([
        { id: 1, result: "pong" },
        { id: 2, error: "Unknown method: nope" },
        { id: 3, error: "nope" },
        { event: "error", message: "The engine received a message it couldn't read." },
      ]),
    );
    expect(lines).toHaveLength(4);
    input.end();
    await new Promise((r) => setTimeout(r, 20));
    expect(closed).toBe(true);
  });
});

describe("helper processes", () => {
  it("stops a helper and the processes it started", async () => {
    const helpers = new HelperRegistry();
    // The helper starts a grandchild; both must stop.
    const child = helpers.start("test", "/bin/sh", ["-c", "sleep 30 & sleep 30"]);
    await new Promise((r) => setTimeout(r, 100));
    expect(helpers.list().map((h) => h.name)).toEqual(["test"]);
    await helpers.stopAll(1000);
    expect(helpers.list()).toEqual([]);
    const alive = await new Promise<boolean>((resolve) => {
      const p = spawn("/bin/sh", ["-c", `pgrep -g ${child.pid} >/dev/null && echo yes || echo no`]);
      let out = "";
      p.stdout.on("data", (b) => (out += b));
      p.on("exit", () => resolve(out.trim() === "yes"));
    });
    expect(alive).toBe(false);
  });

  it("records running helpers and stops a crash's leftovers on next launch", async () => {
    const pidFile = join(mkdtempSync(join(tmpdir(), "climbos-")), "helpers.json");
    const crashed = new HelperRegistry(pidFile);
    const child = crashed.start("left behind", "/bin/sh", ["-c", "sleep 30"]);
    expect(existsSync(pidFile)).toBe(true);
    // A new engine starts and finds the old helper still running.
    expect(HelperRegistry.stopLeftovers(pidFile)).toBe(1);
    await new Promise((r) => child.once("exit", r));
    expect(existsSync(pidFile)).toBe(false);
    expect(HelperRegistry.stopLeftovers(pidFile)).toBe(0);
  });
});
