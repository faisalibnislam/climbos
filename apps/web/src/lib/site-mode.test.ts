import { describe, expect, it } from "vitest";
import { APP_PAUSED, isPausedPath } from "./site-mode";

describe("paused web app", () => {
  it("is paused", () => {
    expect(APP_PAUSED).toBe(true);
  });

  it("switches off the app, admin, sign-in, docs and the app's API", () => {
    for (const path of ["/app", "/app/acme/leads", "/admin", "/admin/users", "/onboarding", "/invite/abc", "/workspaces", "/sign-in", "/auth/callback", "/docs/api", "/api/v1/contacts", "/api/mcp", "/api/search", "/api/connections/google/start", "/api/admin/seed-mailbox/gmail/start"]) {
      expect(isPausedPath(path), path).toBe(true);
    }
  });

  it("keeps the landing site and what people outside the team rely on", () => {
    for (const path of ["/", "/pricing", "/privacy", "/terms", "/demo", "/p/acme/spring", "/l/abc123", "/t/o/abc", "/u/token", "/api/webhooks/stripe", "/api/webhooks/resend", "/api/health", "/apples", "/administrator", "/applications"]) {
      expect(isPausedPath(path), path).toBe(false);
    }
  });
});
