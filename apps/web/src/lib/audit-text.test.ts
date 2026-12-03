import { describe, expect, it } from "vitest";
import { actionText, auditLine, detailsText } from "./audit-text";

describe("audit text", () => {
  it("puts actions, targets and details in words", () => {
    expect(actionText("admin.settings_update")).toBe("Settings update");
    expect(auditLine({ target_type: "platform_setting", target_id: "data_backups", details: { keep: 7, nightly: null } })).toBe("platform setting data backups · keep: 7, nightly: none");
    expect(detailsText({ on: true, tags: [], limits: { per_day: 50 } })).toBe("on: yes, tags: none, limits: per day 50");
  });
});
