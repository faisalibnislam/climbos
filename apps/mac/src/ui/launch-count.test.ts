import { describe, expect, it } from "vitest";
import { launchCount } from "./LaunchScreen";

describe("launch progress counts", () => {
  it("show steps as numbers and bytes in MB", () => {
    expect(launchCount({ done: 3, total: 40 })).toBe("3 of 40");
    expect(launchCount({ done: 28_770_304, total: 2_852_126_720, unit: "bytes" })).toBe("29 of 2,852 MB");
  });
});
