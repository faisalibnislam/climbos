// The cost a person is shown before they agree follows the kind of test: a deck's visits are far longer than a website's.
import { expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MODELS } from "@climbos/cloud/money";
import { costsOf, figuresOf } from "@/lib/costs";
import { siteCost } from "@/lib/more-cost";
import { allOn } from "@/lib/presets";
import { estimate, likelyVisit, models, priceOf, type ModelUse, type Subject } from "@climbos/engine";

vi.mock("server-only", () => ({}));
const { ModelJobs } = await import("./models"), { retestCost } = await import("./problems");
const use: ModelUse = allOn("claude-opus-5-5"), costs = costsOf(use), deck = likelyVisit({ subject: { type: "deck" } }), as = (type: Subject["type"]) => ({ subject: { type } });

test("a retest of a deck takes what a deck's visits do, the servers included", () => {
  expect(retestCost({ costs }, 3, as("deck"))).toBe(siteCost(costs, 3, deck));
  expect(retestCost({ costs }, 3, {})).toBe(siteCost(costs, 3, likelyVisit({})));
  expect(siteCost(costs, 3, deck)).toBeGreaterThan(estimate(use, 3, deck) * 2);
});
const jobs = (more: object) => renderToStaticMarkup(<ModelJobs use={use} costs={costs} onChange={() => {}} disabled={false} note="" visitors={7} {...more} />).replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
test("the owner's models page says what a website test costs, and what a deck or a proposal does", () => {
  const text = jobs({ amounts: figuresOf(use, 7) });
  expect(text).toMatch(/A website test with 7 visitors .*?\$1\.47 at Anthropic About 300 credits/);
  expect(text).toMatch(/A deck or proposal test with 7 readers .*?\$7\.98 at Anthropic About 1,[56]\d0 credits/);
});
test("a team that may choose its models sees credits, and no price of Anthropic's", () => {
  expect(jobs({})).toMatch(/A website test with 7 visitors .*?About 300 credits/);
  expect(jobs({})).not.toMatch(/\$|Anthropic/);
});
test("every model that can be chosen has the same name and prices on the page and in the books", () => {
  expect(models.map(({ id, title }) => ({ id, title, ...priceOf(id) }))).toEqual(Object.entries(MODELS).map(([id, { title, input, output, cacheRead }]) => ({ id, title, input, output, cacheRead })));
  expect(models.map((m) => m.title)).toEqual(["Claude Fable 5.2", "Claude Opus 5.6", "Claude Opus 5.5", "Claude Sonnet 5.6", "Claude Sonnet 5.5", "Claude Haiku 5.5"]);
});
test("Recommended, Balanced and Most thorough start with the newest models", () => {
  const picked: ModelUse[] = [], page = ModelJobs({ use, onChange: (u) => picked.push(u), disabled: false, note: "", visitors: 7 });
  const presses = (n: unknown): (() => void)[] => (Array.isArray(n) ? n.flatMap(presses) : n && typeof n === "object" && "props" in n ? (((p) => [...(typeof p.onClick === "function" ? [p.onClick as () => void] : []), ...presses(p.children)]) as (p: Record<string, unknown>) => (() => void)[])((n as { props: Record<string, unknown> }).props) : []);
  for (const press of presses(page)) press();
  expect(picked.map((u) => [u.visitors, u.report, u.prepare])).toEqual([["claude-haiku-5-5", "claude-sonnet-5-6", "claude-sonnet-5-6"], ["claude-haiku-5-5", "claude-opus-5-6", "claude-sonnet-5-6"], ["claude-sonnet-5-6", "claude-opus-5-6", "claude-sonnet-5-6"], ["claude-opus-5-6", "claude-opus-5-6", "claude-sonnet-5-6"]]);
});
