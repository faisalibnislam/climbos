import { describe, expect, it } from "vitest";
import { ago, syncLabel } from "./local-sync-label";

const now = 10_000_000;

describe("sync indicator wording", () => {
  it("writes every state out in words", () => {
    expect(syncLabel({ kind: "not_set_up", pending: 0 }, now)).toMatchObject({ text: "Saved on this Mac", detail: "Sync isn't set up yet" });
    expect(syncLabel({ kind: "not_set_up", pending: 3 }, now).detail).toBe("Sync isn't set up yet · 3 changes waiting");
    expect(syncLabel({ kind: "synced", at: now - 120_000 }, now).text).toBe("Synced · 2 min ago");
    expect(syncLabel({ kind: "syncing", done: 14, total: 52, label: "changes" }, now).text).toBe("Syncing 14 of 52 changes");
    expect(syncLabel({ kind: "offline", pending: 1 }, now)).toMatchObject({ text: "Offline · 1 change saved on this Mac", action: "retry" });
    expect(syncLabel({ kind: "retrying", pending: 2, attempt: 3, nextAt: now + 19_100, lastError: "Can't reach climbOS" }, now)).toMatchObject({
      text: "Can't reach climbOS · retrying in 20 s",
      detail: "Can't reach climbOS · attempt 3",
      action: "retry",
    });
    expect(syncLabel({ kind: "attention", rejected: 1, reason: "Only owners can approve spend" }, now)).toMatchObject({ text: "1 change wasn't accepted", detail: "Only owners can approve spend" });
    expect(syncLabel({ kind: "update_required", minimum: "0.2.0" }, now)).toMatchObject({ text: "Update climbOS to keep syncing", action: "update" });
    expect(syncLabel({ kind: "signed_out" }, now)).toMatchObject({ text: "Sign in again to sync", action: "sign_in" });
  });

  it("formats how long ago", () => {
    expect(ago(10_000)).toBe("just now");
    expect(ago(5 * 60_000)).toBe("5 min ago");
    expect(ago(3 * 3_600_000)).toBe("3 h ago");
    expect(ago(2 * 86_400_000)).toBe("2 days ago");
  });
});
