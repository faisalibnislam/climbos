// The test of the critics, tested: the pieces, the key, the scoring and a run with answers written here. No key is needed and nothing is asked of Claude.
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeError, inMaterial, suggestCritics, type Advice, type Brain, type CriticPoint, type Request, type Take } from "@climbos/engine";
import { describe, expect, test } from "vitest";
import { Budget } from "../bench/budget.ts";
import { MOST, refusal, runPieces, runSeconds } from "../bench/critics.ts";
import { KEY, SECOND_KEY, type Key } from "../bench/critics-key.ts";
import { PIECES, pieceMaterial, SECONDS } from "../bench/critics-pieces.ts";
import { comparedLine, compareOf, report, rowOf, sameFirst, scoreOf, totalOf, touches } from "../bench/critics-score.ts";

const f = (id: string, words: string) => ({ id, words, what: "" }), key: Key = { faults: [f("vague", "Innovative solutions for everyone"), f("price", "Contact us for prices."), f("button", "Submit")], good: [f("repair", "We mend it free for life")] };
const point = (kind: "change" | "keep", quote: string): CriticPoint => ({ kind, title: "t", why: "w", do: "d", quote, screen: "" }), take = (critic: string, ...points: CriticPoint[]) => ({ critic, verdict: "v", first: "f", points }) as Take;
const advice = (...rests_on: string[]): Advice => ({ do_first: "x", why: "w", rests_on, next: [], disagreements: [], agree: [], watch: "" }), result = (takes: Take[], a: Advice) => ({ takes, advice: a, dollars: 0.1, credits: 25, seconds: 60 });

describe("the pieces", () => {
  test("are twelve: four pages, three emails, three ads, a post and a question, each with three to five faults and two good things", () => {
    expect(PIECES.map((p) => (p.ask.kind === "text" ? p.ask.form : p.ask.kind)).sort()).toEqual(["ad", "ad", "ad", "email", "email", "email", "page", "page", "page", "page", "post", "question"]); expect(Object.keys(KEY).sort()).toEqual(PIECES.map((p) => p.id).sort());
    for (const k of Object.values(KEY)) { expect(k.faults.length).toBeGreaterThanOrEqual(3); expect(k.faults.length).toBeLessThanOrEqual(5); expect(k.good).toHaveLength(2); }
  });
  test("hold every planted word where a critic can quote it, each apart from the others", () => {
    for (const p of PIECES) {
      const m = pieceMaterial(p), all = [...KEY[p.id]!.faults, ...KEY[p.id]!.good], own = [`${m.title}\n${m.text}`, ...(m.pages ?? []).map((x) => x.text)];
      for (const x of all) { expect([p.id, x.id, own.filter((t) => inMaterial(x.words, t)).length]).toEqual([p.id, x.id, 1]); for (const y of all) if (x !== y) expect([p.id, x.id, y.id, touches(x.words, y.words)]).toEqual([p.id, x.id, y.id, false]); }
    }
  });
  test("say nowhere that they are a test", () => { for (const p of PIECES) expect(JSON.stringify([p.ask, p.html, p.pages, p.rivals])).not.toMatch(/\bfaults?\b|planted|on purpose|made[- ]up|bench/i); });
});

describe("the score", () => {
  test("words count from three in a row, or all of them when there are fewer", () => {
    expect(touches("innovative solutions for", "Innovative solutions for everyone")).toBe(true); expect(touches("“Innovative solutions”", "Innovative solutions for everyone")).toBe(false); expect(touches("Submit", "Submit")).toBe(true); expect(touches("free", "We mend it free for life")).toBe(false); expect(touches("", "Submit")).toBe(false); expect(touches("Can’t touch their toes", "people who can't touch their toes")).toBe(true);
  });
  test("a fault is found only by a change that quotes it, and counts once however many quote it", () => {
    const s = scoreOf({ takes: [take("copy", point("change", "Innovative solutions for everyone"), point("change", "something else entirely")), take("brand", point("change", "Innovative solutions for"))], advice: advice("copy 1") }, key); expect(s).toMatchObject({ found: ["vague"], missed: ["price", "button"], alarms: [], other: 1, first: ["Innovative solutions for everyone"] });
  });
  test("praise of a fault and a fault found in something good are false alarms, and praise of something good is praise", () => {
    const s = scoreOf({ takes: [take("copy", point("keep", "Contact us for prices"), point("change", "We mend it free")), take("brand", point("keep", "We mend it free for life"))], advice: advice() }, key); expect(s.found).toEqual([]); expect(s.praised).toEqual(["repair"]); expect(s.other).toBe(0); expect(s.alarms).toEqual([{ critic: "copy", kind: "praised a fault", id: "price" }, { critic: "copy", kind: "faulted what is good", id: "repair" }]);
  });
  test("two reviews agree when their advice rests on the same words, whoever said it", () => {
    const of = (quote: string, critic: string) => scoreOf({ takes: [take(critic, point("change", quote))], advice: advice(`${critic} 1`) }, key); expect(sameFirst(of("Innovative solutions for everyone", "copy"), of("solutions for everyone", "brand"), key)).toBe(true); expect(sameFirst(of("Innovative solutions for everyone", "copy"), of("Contact us for prices", "copy"), key)).toBe(false); expect(sameFirst(of("not planted at all", "copy"), of("planted at all", "brand"), key)).toBe(true); expect(sameFirst(of("", "copy"), of("", "copy"), key)).toBe(false);
  });
  test("a run is added up, and held against an earlier one over the pieces both have", () => {
    const good = result([take("copy", point("change", "Innovative solutions for everyone"), point("keep", "We mend it free"))], advice("copy 1")), poor = result([take("copy", point("keep", "Submit"))], advice("copy 1")), keys = { a: key, b: key }, now = [rowOf("a", [good, good], key), rowOf("b", [good], key)], was = [rowOf("a", [poor, poor], key)];
    expect(now.map((r) => r.same)).toEqual([true, null]); expect(totalOf(now, keys)).toMatchObject({ faults: 9, found: 3, good: 3, praised: 3, alarms: 0, pairs: 1, same: 1, reviews: 3, credits: 75, seconds: 180 }); expect(totalOf(now, keys).dollars).toBeCloseTo(0.3);
    const words = report(now, keys, was); expect(words).toContain("over 1 of 2 pieces"); expect(words).toMatch(/Faults found +3 of 9 \(33%\) +before 0 of 6 \(0%\), now 2 of 6 \(33%\)/); expect(words).toMatch(/False alarms +0 \(0\.0 a review\) +before 2/); expect(words).toMatch(/Time a review +1:00/); expect(report(now, keys)).not.toContain("before"); expect(report([], keys)).toContain("0 of 0");
  });
});

describe("a run", () => {
  /** Finds the first planted words of a piece by looking for them in what was sent, which is all a critic gets. */
  const fake = (asked: Request[], stop = Infinity): Brain => ({ send: async (r) => {
    asked.push(r); if (asked.length > stop) throw new ClaudeError("This test reached its limit.", { needs: "limit" });
    const said = (r.messages[0]!.content as { text?: string }[]).map((x) => x.text ?? "").join("\n"), id = PIECES.find((p) => inMaterial(KEY[p.id]!.faults[0]!.words, said))!.id, k = KEY[id]!, p = (x: object) => ({ title: "t", why: "w", do: "d", screen: "", effort: "hour", where: "", against: { rival: "", quote: "" }, ...x });
    const value = r.job === "report" ? advice(`${/^([a-z]+) \(/m.exec(said.split("THE ANSWERS")[1]!)![1]} 1`) : { verdict: "v", first: "f", points: [p({ kind: "change", quote: k.faults[0]!.words }), p({ kind: "keep", quote: k.good[0]!.words })] };
    return { content: [{ type: "text", text: JSON.stringify(value) }], stopReason: "end_turn", usage: { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 }, model: r.model } as never;
  } }), use = { check: "claude-sonnet-5-6", report: "claude-opus-5-6" }, draw = async () => ({ shots: [{ id: "S1", device: "desktop" as const, at: "top" as const }], pictures: new Map([["S1", new Uint8Array([1])]]) });
  test("reviews every piece twice, sends nothing of the key, and counts what it took", async () => {
    const asked: Request[] = [], got = await runPieces({ brain: fake(asked), use, pieces: PIECES, times: 2, draw }); expect(got.whole).toBe(true); expect(got.rows).toHaveLength(12); expect(asked).toHaveLength(12 * 2 * 5);
    expect(totalOf(got.rows, KEY)).toMatchObject({ found: 24, praised: 24, alarms: 0, same: 12, reviews: 24 }); expect(got.rows[0]!.dollars).toBeGreaterThan(0); expect(got.rows[0]!.credits).toBeGreaterThan(got.rows[0]!.dollars * 100);
    const sent = JSON.stringify(asked); for (const k of Object.values(KEY)) for (const x of [...k.faults, ...k.good]) if (x.what.split(" ").length > 3) expect(sent).not.toContain(x.what); expect(sent.match(/R1, a rival's page/g)!.length).toBeGreaterThan(0);
    expect(new Set(asked.filter((r) => r.job === "check").map((r) => r.model))).toEqual(new Set(["claude-sonnet-5-6"])); expect(suggestCritics(PIECES[0]!.ask)).toHaveLength(4);
  });
  test("stops when its money is used up, and keeps what it has", async () => { const asked: Request[] = [], got = await runPieces({ brain: fake(asked, 23), use, pieces: PIECES, times: 2, draw }); expect(got.whole).toBe(false); expect(got.rows.length).toBeGreaterThan(0); expect(asked.length).toBeLessThan(40); });
  test("spends five dollars at most, inside the bench's own limit", async () => {
    const folder = `${mkdtempSync(join(tmpdir(), "critics-"))}/`, b = new Budget(100, folder), g = b.gateway("k"), ask = (ref: string, dollars: number) => g.cloud("credits.reserve" as never, { ref, model: "claude-opus-5-6", estimate: dollars * 1e6 } as never) as Promise<{ ok: boolean }>;
    expect(MOST).toBe(5); b.only(MOST); expect((await ask("a", 4)).ok).toBe(true); expect((await ask("b", 2)).ok).toBe(false); b.close(); const low = new Budget(1, `${mkdtempSync(join(tmpdir(), "critics-"))}/`); low.only(MOST); expect(low.left).toBe(1); low.close();
  });
  test("refuses to start without the owner's file, even when the shell has a key", () => {
    const folder = mkdtempSync(join(tmpdir(), "critics-")), file = join(folder, ".env.bench"); expect(refusal(file, "sk")).toContain(file); writeFileSync(file, "ANTHROPIC_API_KEY="); expect(refusal(file, "")).toContain("ANTHROPIC_API_KEY"); expect(refusal(file, "sk")).toBeNull(); expect(existsSync(new URL("../.env.bench", import.meta.url)) ? "" : refusal(undefined, "sk")).toBeDefined();
  });
});

describe("texts that were worked on", () => {
  const use = { check: "claude-sonnet-5-6", report: "claude-opus-5-6" }, answers = (now: (ref: string, n: number) => object, asked: Request[]): Brain => ({ send: async (r) => { asked.push(r); const x = SECONDS.find((s) => JSON.stringify(r.messages).includes(s.before.points[0]!.title))!; return { content: [{ type: "text", text: JSON.stringify({ points: x.before.points.map((p, n) => ({ number: n + 1, quote: "", same: "", ...now(p.ref, n) })) }) }], stopReason: "end_turn", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: r.model } as never; } });
  test("have a key for every earlier point, and no longer hold the words that were taken out", () => { expect(Object.keys(SECOND_KEY).sort()).toEqual(SECONDS.map((s) => s.id).sort()); for (const s of SECONDS) { expect(Object.keys(SECOND_KEY[s.id]!).sort()).toEqual(s.before.points.map((p) => p.ref).sort()); for (const p of s.before.points) expect(s.ask.text).not.toContain(p.quote); } });
  test("are judged once for each time, with the model of the chair, and scored against the key", async () => {
    const asked: Request[] = [], got = await runSeconds({ brain: answers(() => ({ now: "fixed" }), asked), use, seconds: SECONDS, times: 2 }); expect(asked).toHaveLength(4); expect(new Set(asked.map((r) => r.model))).toEqual(new Set(["claude-opus-5-6"])); expect(got.map((c) => [c.right, c.of, c.wrong])).toEqual([[3, 4, ["trust 2"]], [3, 4, ["trust 2"]], [2, 4, ["copy 2", "trust 1"]], [2, 4, ["copy 2", "trust 1"]]]);
    expect(comparedLine(got)).toMatch(/^Earlier points judged +10 of 16 right \(63%\)  wrong: email-cart-again trust 2; ad-tea-again copy 2, trust 1$/); expect(comparedLine([])).toBe("");
  });
  test("a point nobody judged is wrong, and a run without money keeps what it has", async () => { expect(compareOf("x", [], { "copy 1": "fixed" })).toEqual({ id: "x", right: 0, of: 1, wrong: ["copy 1"] }); expect(await runSeconds({ brain: { send: async () => { throw new ClaudeError("Out", { needs: "limit" }); } }, use, seconds: SECONDS, times: 2 })).toEqual([]); });
});
