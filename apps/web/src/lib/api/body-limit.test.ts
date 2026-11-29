import { describe, expect, it } from "vitest";
import { BodyTooLarge, readCappedText } from "./body-limit";

const post = (body: string, headers: Record<string, string> = {}) => new Request("https://climbos.app/api/mcp", { method: "POST", body, headers });

describe("readCappedText", () => {
  it("reads bodies under the cap", async () => {
    expect(await readCappedText(post('{"a":1}'), 100)).toBe('{"a":1}');
  });
  it("refuses bodies over the cap, declared or streamed", async () => {
    await expect(readCappedText(post("x".repeat(101)), 100)).rejects.toBeInstanceOf(BodyTooLarge);
    await expect(readCappedText(post("x", { "content-length": "5000" }), 100)).rejects.toBeInstanceOf(BodyTooLarge);
  });
});
