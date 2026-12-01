import { describe, expect, it } from "vitest";
import { connectTarget } from "./connect-account";

describe("Connect links in the desktop app", () => {
  it("reads the provider, workspace and return page from a Connect link", () => {
    expect(connectTarget("/api/connections/google/start?ws=acme&next=%2Fapp%2Facme%2Fruns%2F1")).toEqual({ provider: "google", slug: "acme", next: "/app/acme/runs/1", label: "Google" });
    expect(connectTarget("/api/connections/mailbox/outlook/start?ws=acme")).toEqual({ provider: "outlook", slug: "acme", next: null, label: "Outlook" });
    expect(connectTarget("/api/connections/social/linkedin/start?ws=acme")?.provider).toBe("social");
    expect(connectTarget("/api/connections/meta-ads/start?ws=acme")?.provider).toBe("meta-ads");
    expect(connectTarget("/api/admin/seed-mailbox/gmail/start")).toEqual({ provider: "seed-gmail", slug: null, next: "/admin/outreach-engine", label: "Gmail" });
  });

  it("leaves every other link alone", () => {
    expect(connectTarget("/app/acme/measure")).toBeNull();
    expect(connectTarget("/api/connections/google/callback?code=1")).toBeNull();
    expect(connectTarget("https://example.com/api/connections/google/start", "http://127.0.0.1:5000")).toBeNull();
    expect(connectTarget("http://127.0.0.1:5000/api/connections/google/start?ws=a", "http://127.0.0.1:5000/app/a")?.provider).toBe("google");
  });
});
