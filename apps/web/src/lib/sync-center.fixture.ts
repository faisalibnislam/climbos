// A sync center status for tests (lib/sync-center.test.ts, components/local/sync-center.test.tsx).
import type { SyncCenterStatus } from "./sync-center";

export const at = new Date(2026, 11, 1, 14, 0).getTime();

export function statusFixture(over: Partial<SyncCenterStatus> = {}): SyncCenterStatus {
  return {
    at,
    state: "synced",
    thisMac: { deviceId: "mac-a", name: "Ana's MacBook", version: "1.1.03", isSender: true, sendingHere: true, leaseHolder: "Ana's MacBook" },
    lastSyncedAt: at - 5000,
    send: { total: 0, byType: [] },
    receive: { inProgress: 0, byType: [], lastCheckedAt: at },
    failed: { total: 0, byType: [] },
    conflicts: { total: 0, byType: [] },
    relay: { reachable: true, lastOk: at, latencyMs: 90, error: null, host: "sync.climbos.app" },
    network: { on: true, nearby: 0 },
    macs: [{ deviceId: "mac-a", name: "Ana's MacBook", thisMac: true, isSender: true, nearby: false, lastContactAt: at, via: "this_mac", version: "1.1.03", paused: null }],
    transfers: [],
    paused: null,
    problem: null,
    lastError: null,
    backup: null,
    sharedWork: null,
    can: { seeDiagnostics: false, pauseOthers: false, pauseSharedWork: false },
    ...over,
  };
}
