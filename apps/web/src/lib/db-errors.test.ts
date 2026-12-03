import { describe, expect, it } from "vitest";
import { userMessage } from "./db-errors";

describe("userMessage", () => {
  it("passes through messages our functions raise for people", () => {
    expect(userMessage({ code: "P0001", message: "Too many background jobs this hour. Try again later." }, "x")).toBe(
      "Too many background jobs this hour. Try again later.",
    );
    expect(userMessage({ code: "42501", message: "Only people on the team can start background work." }, "x")).toBe(
      "Only people on the team can start background work.",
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

  it("says today's roles in messages an older database still raises", () => {
    expect(userMessage({ code: "42501", message: "Only owners and editors can use AI." }, "x")).toBe("Only people on the team can use AI.");
    expect(userMessage({ code: "42501", message: "Viewers can't change leads. Ask an owner or editor." }, "x")).toBe("Only people on the team can change leads.");
    expect(userMessage({ code: "42501", message: "Only the workspace owner can connect mailboxes. Ask them to open this page." }, "x")).toBe(
      "Only an Owner or Admin can connect mailboxes. Ask them to open this page.",
    );
    expect(userMessage({ code: "42501", message: "Only owners can change paid lookups." }, "x")).toBe("Only an Owner or Admin can change paid lookups.");
    expect(userMessage({ code: "P0001", message: "The daily AI limit for this workspace is reached. It resets at midnight UTC, or an owner can raise it." }, "x")).toBe(
      "The daily AI limit for this workspace is reached. It resets at midnight UTC, or an Owner or Admin can raise it.",
    );
  });
});
