import { describe, expect, it, vi } from "vitest";
import { setDeploymentEnv } from "@/lib/deployment-env";
import { journeySendingOn } from "./sending-status";

describe("journeySendingOn", () => {
  it("follows the names the engine reports, not the window's empty environment", () => {
    vi.stubEnv("RESEND_API_KEY", "");
    vi.stubEnv("JOURNEYS_FROM_EMAIL", "");
    expect(journeySendingOn()).toBe(false);
    setDeploymentEnv(["RESEND_API_KEY"]);
    expect(journeySendingOn()).toBe(false);
    setDeploymentEnv(["JOURNEYS_FROM_EMAIL"]);
    expect(journeySendingOn()).toBe(true);
    vi.unstubAllEnvs();
  });
});
