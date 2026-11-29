import { describe, expect, it } from "vitest";
import { RECEIPT_WAIT_MS, waitForReceipt } from "./resend-events";

const now = Date.parse("2026-11-29T12:00:00Z");

describe("waitForReceipt", () => {
  it("waits for a recent bounce, complaint or open", () => {
    for (const type of ["bounced", "complained", "opened"]) expect(waitForReceipt(type, "2026-11-29T11:59:55Z", now)).toBe(true);
  });
  it("records old events and events that don't touch a receipt", () => {
    expect(waitForReceipt("bounced", new Date(now - RECEIPT_WAIT_MS - 1).toISOString(), now)).toBe(false);
    expect(waitForReceipt("delivered", "2026-11-29T11:59:55Z", now)).toBe(false);
    expect(waitForReceipt("bounced", undefined, now)).toBe(false);
    expect(waitForReceipt("bounced", "garbage", now)).toBe(false);
  });
});
