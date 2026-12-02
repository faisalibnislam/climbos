import { describe, expect, it, vi } from "vitest";
import { openUrlAnswer } from "./engine-api";

describe("/__climbos/open-url", () => {
  it("opens web addresses through the shell's opener", () => {
    const open = vi.fn();
    expect(openUrlAnswer("POST", { url: "https://example.com/a?b=1" }, open)).toEqual({ status: 200, body: { ok: "Opened" } });
    expect(open).toHaveBeenCalledWith("https://example.com/a?b=1");
  });

  it("refuses anything that isn't a web address, and GET", () => {
    const open = vi.fn();
    for (const url of ["file:///etc/passwd", "javascript:alert(1)", "climbos://localhost/app", "not a url", 42, null]) {
      expect(openUrlAnswer("POST", { url }, open).status).toBe(400);
    }
    expect(openUrlAnswer("GET", { url: "https://example.com" }, open).status).toBe(405);
    expect(open).not.toHaveBeenCalled();
  });
});
