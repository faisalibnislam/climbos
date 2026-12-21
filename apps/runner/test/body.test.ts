// The test the worker saves must fit in the cloud's limit, even with 50 pages checked and a second group that confirms the findings.
import { describe, expect, test, vi } from "vitest";
import { builtIn, completed, confirmPeople, slimVisit, type Run, type Visit } from "@climbos/engine";
import raw from "@climbos/engine/shared/examples.json" with { type: "json" };
import { MOST_BODY } from "@climbos/cloud/sizes";
import { bodyOf, signalsOf } from "../src/body.ts";

const example = (raw as unknown as { run: Run }).run;
/** What the cloud counts: characters and UTF-8 bytes, whichever is more. */
const size = (body: string) => Math.max(body.length, Buffer.byteLength(body, "utf8"));
/** Chinese text, three bytes a character. */
const words = (n: number) => "这是一个很长的页面文字".repeat(Math.ceil(n / 10)).slice(0, n);

/** A finished test of 50 pages, every page's text as long as the runner keeps it, and three more people with 40 long steps each. */
function big(): Run {
  const run = structuredClone(example);
  const pages = Array.from({ length: 50 }, (_, n) => ({ url: `https://shop.example.com/p${n}`, title: `Page ${n}`, text: words(n < 5 ? 6000 : 3000), loadSeconds: 1 }));
  run.audit = { ...run.audit!, pages };
  const steps = (v: Visit) => Array.from({ length: 40 }, (_, n) => ({ ...v.steps[0]!, index: n, act: { ...v.steps[0]!.act, comment: words(400), own_words: words(400), issue: words(200) } }));
  const people = confirmPeople(builtIn[0]!.people, run.setup.personas);
  run.confirm = { visits: run.visits.slice(0, people.length).map((v, n) => ({ ...v, id: `C0${n + 1}`, persona: people[n]!, steps: steps(v) })), findings: [] };
  return run;
}

describe("the body the worker saves", () => {
  test("is the test without its visits, as it was, when it fits", () => {
    const run = structuredClone(example), body = bodyOf(run);
    const { visits: _, ...rest } = run;
    expect(JSON.parse(body)).toEqual({ ...rest, visits: [] });
  });

  test("a 50-page check and a finished second group fit, with every page's text kept", () => {
    const run = big();
    run.confirm!.visits = run.confirm!.visits.map(slimVisit);
    const body = bodyOf(run), kept = JSON.parse(body) as Run;
    expect(size(body)).toBeLessThanOrEqual(MOST_BODY);
    expect(kept.audit!.pages.map((p) => p.text)).toEqual(run.audit!.pages.map((p) => p.text));
  });

  test("a second group still writing its report is cut to its short fields before anything else, and fits", () => {
    const run = big(), whole = JSON.stringify({ ...run, visits: [] });
    expect(size(whole)).toBeGreaterThan(MOST_BODY);
    const body = bodyOf(run), kept = JSON.parse(body) as Run;
    expect(size(body)).toBeLessThanOrEqual(MOST_BODY);
    expect(kept.confirm!.visits.map((v) => [v.id, v.persona.id, v.steps.length])).toEqual(run.confirm!.visits.map((v) => [v.id, v.persona.id, 40]));
    expect(kept.audit!.pages.map((p) => p.text)).toEqual(run.audit!.pages.map((p) => p.text));
  });

  test("whatever happens, a body never passes the cloud's limit", () => {
    const run = big();
    run.audit!.pages = run.audit!.pages.map((p) => ({ ...p, text: words(30_000) }));
    const body = bodyOf(run);
    expect(size(body)).toBeLessThanOrEqual(MOST_BODY);
    expect((JSON.parse(body) as Run).audit!.pages).toHaveLength(50);
  });
});

describe("the numbers sent with a report", () => {
  test("are the engine's counts", () => {
    expect(signalsOf(example)).toEqual({ signals: { people: completed(example).length, acted: completed(example).filter((v) => v.interview!.intent === "act_now").length } });
  });

  test("numbers that can't be counted are left out with a note, and never stop the report", () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const run = structuredClone(example);
    run.setup.subject = { type: "newsletter", title: "News", files: [], fields: {} };
    completed(run)[0]!.steps = null as never;
    expect(signalsOf(run)).toEqual({});
    expect(said).toHaveBeenCalledOnce();
    said.mockRestore();
  });
});
