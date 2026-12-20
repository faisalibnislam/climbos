import { describe, expect, test } from "vitest";
import * as E from "../src/index.ts";

const signal = new AbortController().signal, empty = { title: "T", why: "W", expect: "E", source: "3 campaigns", problem: "", change: "", before: "", after: "", name: "", filter: "", segment: "", subject: "", preview: "", paragraphs: [] as string[], button: "", link: "", graph: "" };
const says = (ideas: unknown[]): E.Brain & { asked: E.Request[] } => { const asked: E.Request[] = []; return { asked, send: async (r) => { asked.push(r); return { content: [{ type: "text", text: JSON.stringify({ ideas }) }] as E.Block[], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model }; } }; };
const open = [{ key: "k1", title: "The button does nothing", area: "Home", severity: "high", times: 2, fix: "Link it." }] as unknown as E.OpenProblem[], model = E.models[0]!.id;

describe("ideas from everything", () => {
  test("reads every kind, and leaves out a problem it made up and a kind it may not suggest", async () => {
    const brain = says([{ ...empty, kind: "website", problem: "P1", change: "Link it." }, { ...empty, kind: "website", problem: "P9" }, { ...empty, kind: "segment", name: "New", filter: "{\"match\":\"all\",\"rules\":[]}" }]);
    const r = await E.findWider(brain, model, { deals: 3 }, ["website", "segment"], open, [], signal);
    expect(r.map((i) => i.kind)).toEqual(["website", "segment"]); expect(r[0]).toMatchObject({ problem: "k1" }); expect(r[1]).toMatchObject({ filter: { match: "all", rules: [] } });
    expect(await E.findWider(says([{ ...empty, kind: "email", segment: "s" }]), model, {}, ["website"], open, [], signal)).toEqual([]);
  });
  test("JSON it got wrong doesn't throw, so the backend can drop that one idea", async () => {
    const r = await E.findWider(says([{ ...empty, kind: "automation", graph: "{not json" }]), model, {}, ["automation"], [], [], signal);
    expect(r).toHaveLength(1); expect((r[0] as { graph: unknown }).graph ?? null).toBeNull();
  });
});
