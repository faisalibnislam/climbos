import { describe, expect, it } from "vitest";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { config } from "./proxy";

const runs = (path: string) => unstable_doesMiddlewareMatch({ config, url: `https://climbos.app${path}` });

describe("proxy matcher", () => {
  it("runs on the paused app's docs and API so they can be switched off", () => {
    for (const path of ["/docs/api", "/api/v1/contacts", "/api/v1/openapi.json", "/api/mcp", "/api/admin/seed-mailbox/gmail/start"]) {
      expect(runs(path), path).toBe(true);
    }
  });

  it("runs on the pages and routes that use the cookie session", () => {
    for (const path of ["/app", "/app/acme", "/app/acme/leads?x=1", "/admin", "/admin/users", "/onboarding", "/invite/abc", "/workspaces", "/sign-in", "/auth/callback", "/auth/google", "/api/search", "/api/connections/google/start"]) {
      expect(runs(path), path).toBe(true);
    }
  });

  it("skips public pages, the API, webhooks and static files", () => {
    for (const path of ["/", "/pricing", "/privacy", "/demo", "/p/acme/spring", "/l/abc123", "/u/token", "/t/o/abc", "/api/webhooks/stripe", "/api/health", "/icon.svg", "/sw.js", "/_next/static/chunks/a.js", "/apples", "/administrator"]) {
      expect(runs(path), path).toBe(false);
    }
  });
});
