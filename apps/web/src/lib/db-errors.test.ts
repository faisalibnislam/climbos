import { describe, expect, it } from "vitest";
import { userMessage } from "./db-errors";

describe("userMessage", () => {
  it("passes through messages our functions raise for people", () => {
    expect(userMessage({ code: "P0001", message: "Too many background jobs this hour. Try again later." }, "x")).toBe(
      "Too many background jobs this hour. Try again later.",
    );
    expect(userMessage({ code: "42501", message: "Only owners and editors can start background work." }, "x")).toBe(
      "Only owners and editors can start background work.",
    );
  });

  it("hides raw database text", () => {
    const fallback = "We couldn't do that.";
    for (const e of [
      { code: "23514", message: "That company belongs to another workspace." },
      { code: "P0001", message: "That company belongs to another workspace." },
      { code: "42501", message: 'new row violates row-level security policy for table "companies"' },
      { code: "23505", message: 'duplicate key value violates unique constraint "companies_domain_key"' },
      { code: "PGRST202", message: "Could not find the function public.enqueue_job" },
      { message: "fetch failed" },
      null,
      undefined,
    ]) {
      expect(userMessage(e, fallback)).toBe(fallback);
    }
  });
});
