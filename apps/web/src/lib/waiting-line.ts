// What a test that waits for a free spot says about its place in line. No time: how long the tests before it take differs too much.
import type { Answer } from "./call";

export function lineSays(line: Answer<"runs.line"> | undefined): string {
  if (!line) return "Waiting for a free spot. Tests start in the order they were asked for.";
  if (line.full) return "Your team has 2 tests going, the most at once. This one starts after one of them.";
  if (!line.before) return "Waiting for a free spot. This test is next.";
  return `Waiting for a free spot. ${line.more ? `More than ${line.before}` : line.before} ${line.before === 1 ? "test starts" : "tests start"} before this one.`;
}
