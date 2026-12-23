// The cost a person is shown before they agree follows the kind of test: a deck's visits are far longer than a website's.
import { expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MODELS } from "@climbos/cloud/money";
import { estimate, likelyVisit, models, type ModelUse, type Subject } from "@climbos/engine";

vi.mock("server-only", () => ({}));
const { ModelJobs, allOn } = await import("./models"), { retestCost } = await import("./problems");
const use: ModelUse = allOn("claude-opus-5-5"), deck = likelyVisit({ subject: { type: "deck" } }), as = (type: Subject["type"]) => ({ subject: { type } });

test("a retest of a deck costs what a deck's visits do, on credit half as much again", () => {
  expect(retestCost({ use, pays: "credit" }, 3, false, as("deck"))).toBe(estimate(use, 3, deck) * 1.5);
  expect(retestCost({ use, pays: "credit" }, 3, true, as("deck"))).toBe(estimate(use, 3, deck));
  expect(retestCost({ use, pays: "key" }, 3, false, as("deck"))).toBe(estimate(use, 3, deck));
  expect(retestCost({ use, pays: "credit" }, 3, false, {})).toBe(estimate(use, 3) * 1.5);
});
test("the models page says what a website test costs, and what a deck or a proposal does", () => {
  const text = renderToStaticMarkup(<ModelJobs use={use} onChange={() => {}} disabled={false} note="" share={1} visitors={7} />).replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  expect(text).toMatch(/A website test with 7 visitors .*?\$2\.26 at Anthropic/);
  expect(text).toMatch(/A deck or proposal test with 7 readers .*?\$7\.98 at Anthropic/);
});
test("every model that can be chosen has the same name and prices on the page and in the books", () => {
  expect(models.map(({ id, title, input, output, cacheRead }) => ({ id, title, input, output, cacheRead }))).toEqual(Object.entries(MODELS).map(([id, { title, input, output, cacheRead }]) => ({ id, title, input, output, cacheRead })));
  expect(models.map((m) => m.title)).toEqual(["Claude Fable 5.2", "Claude Opus 5.6", "Claude Opus 5.5", "Claude Sonnet 5.6", "Claude Sonnet 5.5", "Claude Haiku 5.5"]);
});
test("Balanced and Recommended start with the newest models", () => {
  const picked: ModelUse[] = [], page = ModelJobs({ use, onChange: (u) => picked.push(u), disabled: false, note: "", share: 1, visitors: 7 });
  const presses = (n: unknown): (() => void)[] => (Array.isArray(n) ? n.flatMap(presses) : n && typeof n === "object" && "props" in n ? (((p) => [...(typeof p.onClick === "function" ? [p.onClick as () => void] : []), ...presses(p.children)]) as (p: Record<string, unknown>) => (() => void)[])((n as { props: Record<string, unknown> }).props) : []);
  for (const press of presses(page)) press();
  expect(picked.map((u) => [u.visitors, u.report, u.prepare])).toEqual([["claude-haiku-5-5", "claude-sonnet-5-6", "claude-sonnet-5-6"], ["claude-sonnet-5-6", "claude-opus-5-6", "claude-sonnet-5-6"], ["claude-opus-5-6", "claude-opus-5-6", "claude-sonnet-5-6"]]);
});
