// "Was this useful?" on a finding: pressing a thumb votes, pressing it again takes the vote back.
import { expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("./app", async (orig) => ({ ...(await orig<typeof import("./app")>()), useApp: () => ({ team: "t", role: "viewer" }) }));
vi.mock("@/lib/call", async (orig) => ({ ...(await orig<typeof import("@/lib/call")>()), useData: () => ({ data: { F1: true } }), call: vi.fn(), refresh: vi.fn() }));

const { nextVote, UsefulVote } = await import("./useful-vote");

test("pressing the same thumb again clears the vote; another thumb changes it", () => {
  expect(nextVote(true, true)).toBeNull();
  expect(nextVote(false, false)).toBeNull();
  expect(nextVote(undefined, false)).toBe(false);
  expect(nextVote(undefined, true)).toBe(true);
  expect(nextVote(true, false)).toBe(false);
});

test("two ghost buttons say what they do, and the saved vote is pressed", () => {
  const html = renderToStaticMarkup(<UsefulVote uuid="r1" finding="F1" />);
  expect(html).toMatch(/aria-label="Useful"[^>]*aria-pressed="true"|aria-pressed="true"[^>]*aria-label="Useful"/);
  expect(html).toMatch(/aria-label="Not useful"[^>]*aria-pressed="false"|aria-pressed="false"[^>]*aria-label="Not useful"/);
});

test("a finding with no vote has neither thumb pressed", () => {
  const html = renderToStaticMarkup(<UsefulVote uuid="r1" finding="F2" />);
  expect(html).not.toContain('aria-pressed="true"');
});
