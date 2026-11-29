import { describe, expect, it } from "vitest";
import {
  addWorkingDays,
  composeEmails,
  firstEmailsThisRun,
  inSendWindow,
  managedFromName,
  poolMailboxCap,
  warmupDecision,
  WARMUP_STAGE_CAPS,
} from "./outreach";

const footer = { senderName: "Ann at Acme", postalAddress: "1 High Street, Leeds" };

describe("composing with an unsubscribe link", () => {
  it("adds the link after the footer of every email", () => {
    const r = composeEmails([{ subject: "Hi", body: "One" }, { body: "Two", delay_days: 2 }], {}, footer, { unsubscribeUrl: "https://climbos.app/u/abc" });
    expect(r).toEqual({
      subject: "Hi",
      bodies: [
        "One\n\n--\nAnn at Acme\n1 High Street, Leeds\n\nNot interested? Unsubscribe here and you won't hear from us again: https://climbos.app/u/abc",
        "Two\n\n--\nAnn at Acme\n1 High Street, Leeds\n\nNot interested? Unsubscribe here and you won't hear from us again: https://climbos.app/u/abc",
      ],
      subjects: ["Hi", "Re: Hi"],
      threaded: [true, true],
    });
  });

  it("names managed mail after the business", () => {
    expect(managedFromName("Ann at Acme")).toBe("Ann at Acme via climbOS");
    expect(managedFromName("Ann\r\nBcc: x@y.z")).toBe("Ann Bcc: x@y.z via climbOS");
    expect(managedFromName("  ")).toBe("climbOS");
    expect(managedFromName("a".repeat(300)).length).toBeLessThanOrEqual(120);
  });
});

describe("pool warm-up", () => {
  it("caps a box by the smaller of its cap and its stage, and closes inactive boxes", () => {
    expect(poolMailboxCap({ daily_cap: 30, warmup_stage: 1, status: "active" })).toBe(5);
    expect(poolMailboxCap({ daily_cap: 15, warmup_stage: 5, status: "active" })).toBe(15);
    expect(poolMailboxCap({ daily_cap: 200, warmup_stage: 9, status: "active" })).toBe(WARMUP_STAGE_CAPS[4]);
    expect(poolMailboxCap({ daily_cap: 30, warmup_stage: 3, status: "paused" })).toBe(0);
    expect(poolMailboxCap({ daily_cap: 30, warmup_stage: 3, status: "retired" })).toBe(0);
  });

  it("advances after a clean week with volume, holds otherwise, pauses on bounces or opt-outs", () => {
    const now = new Date("2026-12-10T00:00:00Z");
    const week = "2026-12-02T00:00:00Z";
    expect(warmupDecision({ warmup_stage: 1, stage_changed_at: week, sent_7d: 25, bounced_7d: 0, opted_out_7d: 0, now })).toEqual({ action: "advance", stage: 2 });
    expect(warmupDecision({ warmup_stage: 1, stage_changed_at: "2026-12-08T00:00:00Z", sent_7d: 25, bounced_7d: 0, opted_out_7d: 0, now })).toEqual({ action: "hold" });
    expect(warmupDecision({ warmup_stage: 3, stage_changed_at: week, sent_7d: 30, bounced_7d: 0, opted_out_7d: 0, now })).toEqual({ action: "hold" }); // needs 60 at stage 3
    expect(warmupDecision({ warmup_stage: 2, stage_changed_at: week, sent_7d: 40, bounced_7d: 2, opted_out_7d: 0, now })).toEqual({ action: "hold" }); // 5% bounces: no advance
    expect(warmupDecision({ warmup_stage: 2, stage_changed_at: week, sent_7d: 40, bounced_7d: 4, opted_out_7d: 0, now })).toMatchObject({ action: "pause" });
    expect(warmupDecision({ warmup_stage: 2, stage_changed_at: week, sent_7d: 40, bounced_7d: 0, opted_out_7d: 2, now })).toMatchObject({ action: "pause" });
    expect(warmupDecision({ warmup_stage: 2, stage_changed_at: week, sent_7d: 10, bounced_7d: 3, opted_out_7d: 0, now })).toEqual({ action: "hold" }); // too few to judge
    expect(warmupDecision({ warmup_stage: 5, stage_changed_at: week, sent_7d: 200, bounced_7d: 0, opted_out_7d: 0, now })).toEqual({ action: "hold" });
  });
});

describe("own-mailbox pacing", () => {
  it("sends only on weekdays in working hours, in the business's time zone", () => {
    expect(inSendWindow(new Date("2026-12-02T10:00:00Z"), null)).toBe(true); // Wednesday
    expect(inSendWindow(new Date("2026-12-05T10:00:00Z"), null)).toBe(false); // Saturday
    expect(inSendWindow(new Date("2026-12-02T18:30:00Z"), "UTC")).toBe(false);
    // 14:00 UTC is 09:00 in New York; 13:00 UTC is 08:00 there in winter.
    expect(inSendWindow(new Date("2026-12-02T12:30:00Z"), "America/New_York")).toBe(false);
    expect(inSendWindow(new Date("2026-12-02T14:00:00Z"), "America/New_York")).toBe(true);
    expect(inSendWindow(new Date("2026-12-02T10:00:00Z"), "Not/AZone")).toBe(true); // falls back to UTC
  });

  it("spreads the day's first emails over the window", () => {
    const morning = new Date("2026-12-02T08:00:00Z");
    expect(firstEmailsThisRun(10, morning, null)).toBe(1); // 60 runs left, 10 to send
    expect(firstEmailsThisRun(100, morning, null)).toBe(2);
    expect(firstEmailsThisRun(5, new Date("2026-12-02T17:55:00Z"), null)).toBe(5); // last run: send what's left
    expect(firstEmailsThisRun(0, morning, null)).toBe(0);
    expect(firstEmailsThisRun(5, new Date("2026-12-05T10:00:00Z"), null)).toBe(0);
  });

  it("counts working days", () => {
    expect(addWorkingDays(new Date("2026-12-04T10:00:00Z"), 1).toISOString()).toBe("2026-12-07T10:00:00.000Z"); // Friday → Monday
    expect(addWorkingDays(new Date("2026-12-02T10:00:00Z"), 3).toISOString()).toBe("2026-12-07T10:00:00.000Z"); // Wednesday → Monday
  });
});
