import { afterEach, describe, expect, it, vi } from "vitest";
import { appOrigin } from "./app-url";

afterEach(() => vi.unstubAllEnvs());

describe("appOrigin", () => {
  it("uses APP_URL's origin", () => {
    vi.stubEnv("APP_URL", "https://climbos.app/some/path/");
    expect(appOrigin()).toBe("https://climbos.app");
    vi.stubEnv("APP_URL", "http://localhost:3101");
    expect(appOrigin()).toBe("http://localhost:3101");
  });
  it("falls back to climbos.app", () => {
    vi.stubEnv("APP_URL", "");
    expect(appOrigin()).toBe("https://climbos.app");
    vi.stubEnv("APP_URL", "not a url");
    expect(appOrigin()).toBe("https://climbos.app");
  });
});
