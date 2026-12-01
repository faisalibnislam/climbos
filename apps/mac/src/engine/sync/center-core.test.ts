import { describe, expect, it } from "vitest";
import {
  countsByType,
  countsSentence,
  diagnosticsReport,
  overallState,
  pauseActive,
  pauseEnd,
  plainApplyError,
  plainSyncError,
  redact,
  stepAlerts,
  typeLabel,
  type Problem,
  type StateFacts,
  type SyncCenterStatus,
} from "./center-core";

const ok: StateFacts = {
  inTeam: true,
  paused: false,
  controller: { kind: "synced", at: 1 },
  failed: 0,
  waiting: 0,
  relay: { lastOk: 1, error: null, status: null },
  nearby: 0,
  transferring: false,
};

describe("sync center: the overall state", () => {
  it("maps every state", () => {
    expect(overallState(ok)).toBe("synced");
    expect(overallState({ ...ok, inTeam: false })).toBe("local");
    expect(overallState({ ...ok, paused: true, failed: 3 })).toBe("paused");
    expect(overallState({ ...ok, failed: 2 })).toBe("failed");
    expect(overallState({ ...ok, controller: { kind: "signed_out" } })).toBe("failed");
    expect(overallState({ ...ok, controller: { kind: "update_required", minimum: "2.0.0" } })).toBe("failed");
    expect(overallState({ ...ok, relay: { lastOk: 1, error: "climbOS cloud answered 403", status: 403 } })).toBe("failed");
    expect(overallState({ ...ok, transferring: true, waiting: 9 })).toBe("syncing");
    expect(overallState({ ...ok, relay: { lastOk: 1, error: "fetch failed", status: null }, waiting: 4 })).toBe("offline");
    expect(overallState({ ...ok, waiting: 4 })).toBe("waiting");
    // Still connecting after start-up.
    expect(overallState({ ...ok, relay: { lastOk: null, error: null, status: null } })).toBe("syncing");
  });

  it("isn't offline while a teammate on this network keeps it in sync", () => {
    expect(overallState({ ...ok, relay: { lastOk: null, error: "fetch failed", status: null }, nearby: 1 })).toBe("synced");
    expect(overallState({ ...ok, relay: { lastOk: null, error: "fetch failed", status: null }, nearby: 1, waiting: 2 })).toBe("waiting");
    // A refusal is still a refusal, but a nearby teammate keeps work flowing.
    expect(overallState({ ...ok, relay: { lastOk: null, error: "answered 401", status: 401 }, nearby: 1 })).toBe("synced");
  });
});

describe("sync center: counts by type", () => {
  it("names record types, in counts", () => {
    expect(typeLabel("public.companies", 1)).toBe("company change");
    expect(typeLabel("public.companies", 12)).toBe("company changes");
    expect(typeLabel("public.activities", 3)).toBe("notes");
    expect(typeLabel("public.lead_imports", 2)).toBe("lead import changes");
    expect(typeLabel("public.company_tools", 1)).toBe("company tool change");
  });

  it("orders by count and writes a sentence", () => {
    const by = countsByType([
      { tbl: "public.activities", n: 3 },
      { tbl: "public.companies", n: 12 },
      { tbl: "public.deals", n: 0 },
    ]);
    expect(by.map((t) => t.type)).toEqual(["public.companies", "public.activities"]);
    expect(countsSentence(by)).toBe("12 company changes and 3 notes");
    expect(countsSentence(countsByType([{ tbl: "public.a", n: 1 }, { tbl: "public.b", n: 2 }, { tbl: "public.c", n: 3 }, { tbl: "public.d", n: 4 }, { tbl: "public.e", n: 5 }]))).toBe("5 e changes, 4 d changes, 3 c changes and 3 other changes");
    expect(countsSentence([])).toBe("");
  });
});

describe("sync center: errors in plain words", () => {
  it("says what happened and what to do", () => {
    expect(plainSyncError("fetch failed")).toMatch(/Can't reach the climbOS cloud\. Check this Mac's internet connection/);
    expect(plainSyncError("climbOS cloud answered 403")).toMatch(/Sign out and sign in again/);
    expect(plainSyncError("climbOS cloud answered 503")).toMatch(/having trouble/);
    expect(plainSyncError("climbOS cloud answered 429")).toMatch(/slow down/);
    expect(plainSyncError("something odd")).toMatch(/Copy diagnostics/);
    expect(plainSyncError(null)).toBeNull();
    expect(plainApplyError('column "x" of relation "companies" does not exist')).toMatch(/Update climbOS/);
    expect(plainApplyError("insert or update violates foreign key constraint")).toMatch(/Retry after the next sync/);
    expect(plainApplyError("duplicate key value violates unique constraint")).toMatch(/clashes/);
    expect(plainApplyError("new row violates check constraint")).toMatch(/rules/);
    expect(plainApplyError("weird")).toMatch(/couldn't be saved/);
  });
});

describe("sync center: pause and auto-resume", () => {
  const now = new Date(2026, 11, 1, 15, 30).getTime();
  it("ends in an hour, tomorrow at 8, or when resumed", () => {
    expect(pauseEnd("1h", now)).toBe(now + 3600_000);
    const t = new Date(pauseEnd("tomorrow", now)!);
    expect([t.getDate(), t.getHours(), t.getMinutes()]).toEqual([2, 8, 0]);
    expect(pauseEnd("until_resumed", now)).toBeNull();
  });
  it("resumes by itself once the time has passed", () => {
    expect(pauseActive({ until: now + 1 }, now)).toBe(true);
    expect(pauseActive({ until: now }, now)).toBe(false);
    expect(pauseActive({ until: null }, now)).toBe(true);
    expect(pauseActive(null, now)).toBe(false);
  });
});

describe("sync center: the 15-minute alert rule", () => {
  const p = (key: string, since: number): Problem => ({ key, since, title: "climbOS can't sync from this Mac", message: "Can't reach the cloud.", action: "Check the internet." });
  const M = 60_000;

  it("stays on the icon for short hiccups, then alerts once, then says resolved", () => {
    let ledger = {};
    let r = stepAlerts(ledger, [p("offline", 0)], 5 * M);
    expect(r.send).toEqual([]);
    // Cleared before 15 minutes: nothing, ever.
    r = stepAlerts(r.ledger, [], 10 * M);
    expect(r.send).toEqual([]);
    expect(r.ledger).toEqual({});

    ledger = stepAlerts({}, [p("offline", 0)], 1 * M).ledger;
    r = stepAlerts(ledger, [p("offline", 0)], 15 * M);
    expect(r.send).toEqual([{ key: "offline", kind: "problem", title: "climbOS can't sync from this Mac", body: "Can't reach the cloud. Check the internet." }]);
    // Once per problem.
    r = stepAlerts(r.ledger, [p("offline", 0)], 40 * M);
    expect(r.send).toEqual([]);
    r = stepAlerts(r.ledger, [], 41 * M);
    expect(r.send).toEqual([{ key: "offline", kind: "resolved", title: "Resolved: climbOS can't sync from this Mac", body: expect.stringMatching(/working again/) }]);
    expect(r.ledger).toEqual({});
  });

  it("counts from when the problem started, not when it was first noticed", () => {
    expect(stepAlerts({}, [p("mac_away:x", 0)], 20 * M).send).toHaveLength(1);
  });

  it("alerts each problem on its own", () => {
    const r = stepAlerts({}, [p("a", 0), p("b", 0)], 16 * M);
    expect(r.send.map((s) => s.key)).toEqual(["a", "b"]);
    const r2 = stepAlerts(r.ledger, [p("b", 0)], 17 * M);
    expect(r2.send).toEqual([expect.objectContaining({ key: "a", kind: "resolved" })]);
  });
});

describe("sync center: diagnostics", () => {
  it("takes secrets and personal data out", () => {
    const line = redact(
      "push for ana@example.com failed: Bearer eyJhbGciOiJIUzI1NiJ9abcdefghijklmnop at https://sync.climbos.app/v1/teams/abc123/push?x=1 from 192.168.1.20 in /Users/ana/Library id 1b4e28ba-2fa1-11d2-883f-0016d3cca427 key=sk_live_abcdefghijkl",
    );
    expect(line).not.toMatch(/ana@|eyJ|abc123|192\.168|\/Users\/ana|1b4e28ba|sk_live/);
    expect(line).toContain("https://sync.climbos.app");
    expect(line).toContain("[email]");
  });

  it("is a plain report with counts and no names", () => {
    const status: SyncCenterStatus = {
      at: Date.UTC(2026, 11, 1),
      state: "waiting",
      thisMac: { deviceId: "dev-1", name: "Ana's MacBook", version: "1.1.02", isSender: true, sendingHere: true, leaseHolder: null },
      lastSyncedAt: null,
      send: { total: 15, byType: countsByType([{ tbl: "public.companies", n: 12 }, { tbl: "public.activities", n: 3 }]) },
      receive: { inProgress: 0, byType: [], lastCheckedAt: null },
      failed: { total: 0, byType: [] },
      relay: { reachable: false, lastOk: null, latencyMs: 120, error: "Can't reach", host: "sync.climbos.app" },
      network: { on: true, nearby: 0 },
      macs: [
        { deviceId: "dev-1", name: "Ana's MacBook", thisMac: true, isSender: true, nearby: false, lastContactAt: 1, via: "this_mac", version: "1.1.02", paused: null },
        { deviceId: "dev-2", name: "Ben's iMac", thisMac: false, isSender: false, nearby: false, lastContactAt: 1, via: "cloud", version: "1.1.01", paused: null, report: { state: "synced", waitingToSend: 0, failed: 0, relayOk: true, latencyMs: 80, lastError: null, at: 1 } },
      ],
      transfers: [],
      paused: null,
      problem: null,
      lastError: null,
      backup: null,
      sharedWork: null,
      can: { seeDiagnostics: true, pauseOthers: true, pauseSharedWork: false },
    };
    const text = diagnosticsReport({ status, errors: [{ at: 1, source: "sync", message: "fetch failed for ana@example.com" }], platform: "darwin arm64" });
    expect(text).toContain("climbOS version: 1.1.02");
    expect(text).toContain("Mac id: dev-1");
    expect(text).toContain("Waiting to send: 15 (public.companies=12, public.activities=3)");
    expect(text).toContain("Relay: sync.climbos.app; reachable no; latency 120 ms");
    expect(text).toContain("Mac 2; version 1.1.01");
    expect(text).not.toMatch(/Ana|Ben|ana@/);
  });
});
