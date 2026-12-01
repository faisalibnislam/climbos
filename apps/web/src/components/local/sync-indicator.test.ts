import { describe, expect, it } from "vitest";
import { describeCloud } from "./sync-indicator";

const now = 10_000_000;

describe("the climbOS cloud in words (Admin › Devices)", () => {
  it("describes the cloud relay", () => {
    expect(describeCloud({ ok: true, lastOk: now - 1000, error: null }, now)).toMatchObject({ text: "Connected", tone: "good" });
    expect(describeCloud({ ok: false, lastOk: now - 600_000, error: "fetch failed" }, now)).toMatchObject({ text: "Can't connect", tone: "warn", detail: expect.stringContaining("Last reached 10 min ago") });
    expect(describeCloud({ ok: false, lastOk: null, error: null }, now)).toMatchObject({ text: "Connecting" });
    expect(describeCloud(undefined, now).text).toBe("Not set up");
  });
});
