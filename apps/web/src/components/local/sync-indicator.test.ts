import { describe, expect, it } from "vitest";
import { describeCloud, describeSync } from "./sync-indicator";

const now = 10_000_000;
const base = { state: { kind: "synced" as const, at: now - 1000 }, pending: 0, teammates: 2, teammatesOnline: 0, isSender: false };

describe("Mac app sync indicator", () => {
  it("says it's synced through the cloud when no teammate is on this network", () => {
    expect(describeSync({ ...base, cloud: { ok: true, lastOk: now - 1000, error: null } }, now)).toMatchObject({ text: "Synced · just now", tone: "good", detail: "Up to date through the climbOS cloud." });
  });

  it("names teammates nearby and the cloud together", () => {
    expect(describeSync({ ...base, teammatesOnline: 1, pending: 3, cloud: { ok: true, lastOk: now, error: null } }, now)).toMatchObject({ text: "Syncing 3 changes", detail: "Sending through 1 teammate nearby and the climbOS cloud." });
  });

  it("says changes are waiting when neither the cloud nor a teammate can be reached", () => {
    expect(describeSync({ ...base, pending: 2, cloud: { ok: false, lastOk: null, error: "fetch failed" } }, now)).toMatchObject({ text: "No teammates online · 2 changes waiting", retry: true });
  });

  it("says when this is the only Mac", () => {
    expect(describeSync({ ...base, teammates: 0 }, now).text).toBe("Only this Mac");
    expect(describeSync({ ...base, teammates: 0, cloud: { ok: true, lastOk: now, error: null } }, now)).toMatchObject({ text: "Only this Mac", tone: "quiet" });
  });

  it("says the cloud can't be reached even with no teammates", () => {
    expect(describeSync({ ...base, teammates: 0, cloud: { ok: false, lastOk: null, error: "fetch failed" } }, now)).toMatchObject({ text: "Cloud sync can't connect", tone: "warn", retry: true });
  });

  it("describes the cloud relay for the details and Admin › Devices", () => {
    expect(describeCloud({ ok: true, lastOk: now - 1000, error: null }, now)).toMatchObject({ text: "Connected", tone: "good" });
    expect(describeCloud({ ok: false, lastOk: now - 600_000, error: "fetch failed" }, now)).toMatchObject({ text: "Can't connect", tone: "warn", detail: expect.stringContaining("Last reached 10 min ago") });
    expect(describeCloud({ ok: false, lastOk: null, error: null }, now)).toMatchObject({ text: "Connecting" });
    expect(describeCloud(undefined, now).text).toBe("Not set up");
  });
});
