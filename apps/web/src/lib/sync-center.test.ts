import { describe, expect, it } from "vitest";
import { clockTime, countsSentence, headline, iconView, lasted, macLine, pollMs } from "./sync-center";
import { at, statusFixture } from "./sync-center.fixture";

const waiting = { total: 15, byType: [{ type: "public.companies", label: "company changes", count: 12 }, { type: "public.activities", label: "notes", count: 3 }] };

describe("sync center words and icon", () => {
  it("maps every state to an icon and a label that says it in words", () => {
    expect(iconView(statusFixture())).toMatchObject({ glyph: "check", tone: "good", count: null, label: "Sync status: All synced" });
    expect(iconView(statusFixture({ state: "syncing" }))).toMatchObject({ glyph: "arrows", spinning: true, tone: "busy" });
    expect(iconView(statusFixture({ state: "waiting", send: waiting }))).toMatchObject({ glyph: "arrows", tone: "warn", count: 15, label: "Sync status: 15 changes waiting to send" });
    expect(iconView(statusFixture({ state: "failed", failed: { total: 2, byType: [] } }))).toMatchObject({ tone: "bad", count: 2, label: expect.stringMatching(/Needs you\.$/) });
    expect(iconView(statusFixture({ state: "offline", send: waiting }))).toMatchObject({ glyph: "slash", tone: "quiet", count: 15, label: "Sync status: Offline" });
    expect(iconView(statusFixture({ state: "paused", paused: { until: null, by: "you", byName: null } }))).toMatchObject({ glyph: "pause", label: "Sync status: Sync paused until you resume" });
    expect(iconView(statusFixture({ state: "local" }))).toMatchObject({ glyph: "slash", label: "Sync status: Only on this Mac" });
  });

  it("draws a thin ring for big transfers only", () => {
    const t = (total: number, done: number) => statusFixture({ state: "syncing", transfers: [{ id: "s", kind: "sync_send", label: "Sending", done, total, unit: "changes", startedAt: at, detail: null, slow: null }] });
    expect(iconView(t(50, 10)).ring).toBeNull();
    expect(iconView(t(2000, 500)).ring).toBe(25);
    const model = statusFixture({ transfers: [{ id: "m", kind: "model", label: "Downloading e5", done: 30, total: 100, unit: "bytes", startedAt: at, detail: null, slow: null }] });
    expect(iconView(model).ring).toBe(30);
  });

  it("writes one-line subtitles, with how long a problem has lasted", () => {
    expect(headline(statusFixture(), at)).toEqual({ title: "All synced", subtitle: "Last synced just now" });
    expect(headline(statusFixture({ state: "waiting", send: waiting }), at).title).toBe("15 changes waiting to send");
    const offline = statusFixture({ state: "offline", send: waiting, problem: { key: "offline", since: at - 20 * 60_000, title: "x", message: "", action: "" } });
    expect(headline(offline, at)).toEqual({ title: "Offline", subtitle: "15 changes saved on this Mac until it's back online · for 20 min" });
    expect(headline(statusFixture({ state: "paused", paused: { until: at + 3600_000, by: "admin", byName: "Ben" } }), at)).toEqual({ title: "Sync paused until 3:00 PM", subtitle: "Paused by Ben; changes stay on this Mac" });
    expect(headline(statusFixture({ state: "failed", failed: { total: 1, byType: [] } }), at).title).toBe("1 change couldn't be saved here");
  });

  it("speeds up while syncing or open, and backs off when idle", () => {
    expect(pollMs(statusFixture({ state: "syncing" }), false, 0)).toBe(1000);
    expect(pollMs(statusFixture(), true, 9)).toBe(2000);
    expect(pollMs(statusFixture({ state: "waiting" }), false, 0)).toBe(5000);
    expect(pollMs(statusFixture(), false, 0)).toBe(15_000);
    expect(pollMs(statusFixture(), false, 4)).toBe(30_000);
  });

  it("says times, counts and Macs plainly", () => {
    expect(countsSentence(waiting.byType)).toBe("12 company changes and 3 notes");
    expect(lasted(3 * 3600_000)).toBe("3 h");
    expect(clockTime(new Date(2026, 11, 2, 8).getTime(), at)).toBe("tomorrow at 8:00 AM");
    const mac = { deviceId: "b", name: "Ben", thisMac: false, isSender: false, nearby: false, lastContactAt: at - 180_000, via: "cloud" as const, version: null, paused: null };
    expect(macLine(mac, at)).toBe("Seen 3 min ago through the cloud");
    expect(macLine({ ...mac, nearby: true }, at)).toBe("On this network now");
    expect(macLine({ ...mac, paused: { until: at + 3600_000, byName: "Ana" } }, at)).toBe("Paused until 3:00 PM");
  });
});
