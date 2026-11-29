import { describe, expect, it } from "vitest";
import { scrubEvent, scrubText, startErrorTracking } from "./errors";

describe("worker error tracking", () => {
  it("is off without SENTRY_DSN", async () => {
    const t = await startErrorTracking({});
    expect(() => t.capture(new Error("x"))).not.toThrow();
    await t.flush();
  });

  it("scrubs emails, credentials and query strings", () => {
    const s = scrubText("postgres://u:pw@db/x and a@b.co at https://x.io/p?token=1");
    expect(s).not.toContain("pw");
    expect(s).not.toContain("a@b.co");
    expect(s).not.toContain("token=1");
  });

  it("drops the request and personal details from events", () => {
    const e = scrubEvent({
      user: { id: "1" },
      request: { headers: { cookie: "x" } },
      extra: { email: "a@b.co", DATABASE_URL: "postgres://u:p@h/db", note: "for c@d.io" },
      exception: { values: [{ value: "fail for a@b.co", stacktrace: { frames: [{ vars: { k: 1 } }] } }] },
    });
    expect(e.request).toBeUndefined();
    expect(e.extra).toEqual({ email: "[redacted]", DATABASE_URL: "[redacted]", note: "for [email]" });
    expect(e.exception?.values?.[0]).toEqual({ value: "fail for [email]", stacktrace: { frames: [{}] } });
  });
});
