import { describe, expect, it, vi } from "vitest";
import { validTimeZone } from "./business-profile";
import { evaluate, INTEGRATIONS, type IntegrationCheck } from "./platform-status";

vi.mock("server-only", () => ({}));

const check = (id: string) => INTEGRATIONS.flatMap((g) => g.checks).find((c) => c.id === id) as IntegrationCheck;

describe("platform status", () => {
  it("reports configured, partly set and missing without reading values", () => {
    const resend = check("resend");
    expect(evaluate(resend, { RESEND_API_KEY: "re_x", JOURNEYS_FROM_EMAIL: "j@send.example" })).toEqual({ state: "ok", missing: [], optionalSet: [] });
    expect(evaluate(resend, { RESEND_API_KEY: "re_x" })).toEqual(expect.objectContaining({ state: "partial", missing: ["JOURNEYS_FROM_EMAIL"] }));
    expect(evaluate(resend, { RESEND_API_KEY: "  " }).state).toBe("missing");
    // Only names come back, never values.
    expect(JSON.stringify(evaluate(resend, { RESEND_API_KEY: "re_secret_value" }))).not.toContain("re_secret_value");
  });

  it("handles either-or names and the worker switch", () => {
    expect(evaluate(check("errors"), { NEXT_PUBLIC_SENTRY_DSN: "https://x" }).state).toBe("ok");
    expect(evaluate(check("errors"), {}).missing).toEqual(["SENTRY_DSN or NEXT_PUBLIC_SENTRY_DSN"]);
    expect(evaluate(check("worker"), { WORKER_ENABLED: "false" }).missing).toEqual(["WORKER_ENABLED=true"]);
    expect(evaluate(check("worker"), { WORKER_ENABLED: "true" }).state).toBe("ok");
  });

  it("lists optional settings that are present", () => {
    expect(evaluate(check("polar"), { POLAR_ACCESS_TOKEN: "t", POLAR_WEBHOOK_SECRET: "s", POLAR_SERVER: "sandbox" }).optionalSet).toEqual(["POLAR_SERVER"]);
  });
});

describe("time zones", () => {
  it("accepts IANA names and refuses anything else", () => {
    expect(validTimeZone("Europe/London")).toBe(true);
    expect(validTimeZone("America/Argentina/Buenos_Aires")).toBe(true);
    expect(validTimeZone("Mars/Olympus")).toBe(false);
    expect(validTimeZone("Europe/London; drop")).toBe(false);
    expect(validTimeZone("")).toBe(false);
  });
});
