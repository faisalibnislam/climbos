import { describe, expect, it } from "vitest";
import { nativeKinds } from "./native-kinds";

describe("nativeKinds", () => {
  it("follows the shell's answer and keeps the last one when asking fails", async () => {
    let answer: string[] | Error = [];
    const k = nativeKinds(async () => {
      if (answer instanceof Error) throw answer;
      return answer;
    }, 60_000);
    await k.refresh();
    expect(k.has("worker_cleanup")).toBe(false);
    answer = ["worker_cleanup", "journey_tick"];
    await k.refresh();
    expect(k.has("worker_cleanup")).toBe(true);
    expect(k.has("outreach_tick")).toBe(false);
    answer = new Error("no such command");
    await k.refresh();
    expect(k.has("journey_tick")).toBe(true);
    answer = [];
    await k.refresh();
    expect(k.has("journey_tick")).toBe(false);
    k.stop();
  });
});
