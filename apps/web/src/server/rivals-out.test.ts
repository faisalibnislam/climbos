// A shelf with rivals somebody added holds other businesses. Whatever leaves the team calls them by a letter and shows no picture of them. A stand-in answers for Claude, the cloud and the tracker.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { readShelf, type Brain, type Request, type Run } from "@climbos/engine";
import { packaging, rivals } from "../../../../packages/engine/test/idea-reports";

vi.mock("server-only", () => ({}));
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const at = vi.hoisted(() => ({ run: null as unknown, before: [] as object[], sent: [] as [string, Record<string, unknown>][], asked: [] as unknown[], says: "", row: {} as object }));
vi.mock("./cloud", () => { class CloudError extends Error { constructor(public code: string, message: string) { super(message); } } return { CloudError, env: () => "https://runner.test", site: () => "https://climbos.test", cloud: async (fn: string, args: Record<string, unknown>) => {
  at.sent.push([fn, args]);
  const run = at.run as Run;
  return ({ "runs.get": { ...at.row, uuid: "u1", status: "finished", host: "shop.example", body: JSON.stringify({ ...run, visits: [] }), visits: run.visits.map((v) => ({ visit: v.id, body: JSON.stringify(v) })) }, "afterwards.questions": at.before, "models.ofTeam": { team: "team1", use: { questions: "claude-opus-5-6" } } } as Record<string, unknown>)[fn] ?? null;
} }; });
const brain: Brain = { async send(r: Request) { at.asked.push(r); return { content: [{ type: "text", text: JSON.stringify({ answer: at.says }) }], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model } as never; } };
vi.mock("./people", async (original) => { const real = await original<Any>(); return { ...real, answerOf: async (_: string, __: string, model: string, run: Run, visit: Run["visits"][number], before: never[], question: string, signal: AbortSignal, out?: (t: string) => string) => (await import("@climbos/engine")).askVisitor(brain, model, run, visit, before, question, signal, out) }; });
const { mayServe, picturesShown } = await import("./share-images"), api = await import("./api"), { custom } = await import("./actions");

const theirs = /Oatsworth|Dale/i, signal = new AbortController().signal;
/** Its pictures as the browser that drew them named them: the shelf in six orders, and what each picked up. */
const drawn = (run: Run): Run => ({ ...run, visits: run.visits.map((v, i) => ({ ...v, steps: v.steps.map((s, n) => ({ ...s, screenshot: n === 1 ? `close-${"ABCDEF"[i % 6]}-1.jpg` : `shelf-${(i % 6) + 1}.jpg` })) })) });
const real = drawn(rivals().run), own = readShelf(real.setup.subject!).things.find((t) => t.own)!.id, ALL = [1, 2, 3, 4, 5, 6].map((n) => `shelf-${n}.jpg`).concat([..."ABCDEF"].map((l) => `close-${l}-1.jpg`));
beforeEach(() => { Object.assign(at, { run: real, before: [], sent: [], asked: [], says: "Fine." }); });

describe("a shared link of a shelf with real rivals", () => {
  test("serves only the close-ups of the tested one, whichever parts it shows and whatever name somebody guesses", async () => {
    for (const parts of [null, ["overview", "visitors"]]) {
      expect([...picturesShown(real, parts)!]).toEqual([`close-${own}-1.jpg`]);
      const served = []; for (const name of ALL) if (await mayServe(`real${String(parts)}`, name, async () => ({ run: real, parts }))) served.push(name);
      expect(served).toEqual([`close-${own}-1.jpg`]);
    }
  });
  test("serves all of them when the rivals are made up", async () => {
    const made = drawn(packaging().run); expect(picturesShown(made, null)).toBeNull(); expect(await mayServe("made", "shelf-1.jpg", async () => ({ run: made, parts: null }))).toBe(true);
  });
});

describe("what a program is told", () => {
  test("an answer comes from a visit without their names, also when the team asked before, and so does what it says", async () => {
    const visit = real.visits[1]!; at.before = [{ visit: visit.id, question: "Why not Oatsworth Barista?", answer: "Oatsworth Barista costs less." }]; at.says = "I took Oatsworth Barista.";
    const { answer } = await api.ask({ token: "cos_x", source: "api" }, "u1", visit.id, "What did you take?", signal);
    expect(answer).toMatch(/^I took Rival [A-F]\.$/); expect(JSON.stringify(at.asked)).toContain("What did you take?");
    expect(JSON.stringify(at.asked)).not.toMatch(theirs);
  });
  test("a fix goes to GitHub, Linear or Jira without them", async () => {
    const finding = real.analysis!.findings.find((f) => theirs.test(f.detail))!; expect(finding).toBeTruthy();
    await custom["fixes.send"]({ token: "t", request: new Request("https://climbos.test") } as never, { team: "team1" as never, uuid: "u1", finding: finding.id, tracker: "t1" });
    const [, sent] = at.sent.find(([fn]) => fn === "fixes.send")!; expect(sent.markdown).toContain("Rival "); expect(`${String(sent.title)} ${String(sent.markdown)}`).not.toMatch(theirs);
  });
  test("a report in full has no name of theirs", async () => {
    Object.assign(at.row, { date: 1, updatedAt: 1, visitors: 10, done: 10, charged: 0, limit: 0, score: null, subject: "shelf" });
    for (const got of [await api.get({ token: "cos_x", source: "api" }, "u1"), await api.read({ token: "cos_x", source: "mcp" }, "u1")]) { expect(JSON.stringify(got)).toContain("Rival "); expect(JSON.stringify(got)).not.toMatch(theirs); }
  });
});
