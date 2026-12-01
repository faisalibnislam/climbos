import { describe, expect, it } from "vitest";
// @ts-expect-error plain JavaScript build script
import { bumpVersion, formatVersion, parseVersion, readVersion, toSemver } from "../scripts/version.mjs";

describe("climbOS version rules (MAJOR.UPDATE.PATCH)", () => {
  it("a small update or fix raises only the patch", () => {
    expect(bumpVersion("1.0.05", "patch")).toBe("1.0.06");
    expect(bumpVersion("1.0.00", "patch")).toBe("1.0.01");
    expect(bumpVersion("1.0.99", "patch")).toBe("1.0.100");
  });

  it("a big update raises the update number and keeps the patch", () => {
    expect(bumpVersion("1.0.05", "update")).toBe("1.1.05");
    expect(bumpVersion("1.9.12", "update")).toBe("1.10.12");
  });

  it("a major release needs explicit approval and resets update and patch", () => {
    expect(() => bumpVersion("1.4.07", "major")).toThrow(/explicit approval/);
    expect(bumpVersion("1.4.07", "major", { majorApproved: true })).toBe("2.0.00");
  });

  it("shows the patch in at least two digits; semver copies drop the leading zero", () => {
    expect(formatVersion(parseVersion("1.0.5"))).toBe("1.0.05");
    expect(toSemver("1.0.05")).toBe("1.0.5");
    expect(toSemver("12.30.400")).toBe("12.30.400");
    expect(() => parseVersion("1.0")).toThrow();
  });

  it("apps/mac/VERSION is in the release format", () => {
    expect(readVersion()).toMatch(/^\d+\.\d+\.\d{2,}$/);
  });
});
