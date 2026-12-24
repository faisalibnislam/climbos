// What a person reads when something they sent doesn't fit. Zod's own words ("Too small: expected array to have >=1 items") reached the People page on 2026-12-25.
import { expect, test, vi } from "vitest";
import { z } from "zod";
vi.mock("server-only", () => ({}));
const { readable } = await import("./tests");
const says = (shape: z.ZodType, value: unknown) => { const r = shape.safeParse(value); return r.success ? "" : readable(r.error); };

test("sizes and kinds are said in plain words", () => {
  expect(says(z.object({ people: z.array(z.string()).min(1) }), { people: [] })).toBe("people: Add at least 1.");
  expect(says(z.object({ people: z.array(z.string()).max(50) }), { people: Array(51).fill("a") })).toBe("people: Keep it to 50 at most.");
  expect(says(z.object({ name: z.string().min(1) }), { name: "" })).toBe("name: This can’t be empty.");
  expect(says(z.object({ name: z.string().min(3) }), { name: "a" })).toBe("name: Use at least 3 characters.");
  expect(says(z.object({ name: z.string().max(5) }), { name: "abcdef" })).toBe("name: Keep it to 5 characters.");
  expect(says(z.object({ most: z.number().min(2) }), { most: 1 })).toBe("most: Use 2 or more.");
  expect(says(z.object({ most: z.number().max(9) }), { most: 10 })).toBe("most: Use 9 or less.");
  expect(says(z.array(z.string()).min(1), [])).toBe("The request: Add at least 1.");
});
test("words of our own stay as they are, and nothing keeps a >= sign", () => {
  expect(says(z.object({ about: z.string().max(2, "Keep the description to 2 characters.") }), { about: "abc" })).toBe("about: Keep the description to 2 characters.");
  for (const [shape, bad] of [[z.array(z.string()).min(4), []], [z.number().gt(3), 1], [z.string().max(1), "abc"]] as const) expect(says(shape, bad)).not.toMatch(/[<>]=?|expected/);
});
