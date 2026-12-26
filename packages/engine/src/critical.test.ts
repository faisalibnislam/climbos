// Visitors are hard to please by default (the owner's wish of 2026-12-26): they arrive cold, a polished look earns nothing, and "done" is only for who got what they came for.
import { describe, expect, it } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as E from "./index.ts";
import { over, stoppedByStudy } from "./prompts.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (raw as any).run as E.Run, signal = new AbortController().signal;
/** What the writer of reasons is told for a kind of test. */
const told = async (type: keyof typeof E.KINDS, subject?: E.Subject) => {
  const asked: E.Request[] = [], brain: E.Brain = { send: async (r) => { asked.push(r); throw new Error("recorded"); } };
  await new E.Analyst(brain, "m", signal).situations(run.visits, run.site!, E.KINDS[type]!, subject).catch(() => {});
  return String(asked[0]!.system[0]!.text);
};

describe("people arrive without anyone vouching for the site", () => {
  it("nobody they know recommends it, and they have decided nothing", async () => {
    for (const type of ["website", "page", "prototype"] as const) {
      const words = await told(type);
      expect(words).toContain("nobody they know has used it, recommends it or asks them to order from it");
      expect(words).toContain("At most one person in five arrives ready to go ahead");
      expect(words).toContain("everyone has a reason of their own to look at it");
    }
  });
  it("an ad, a post and an email keep reasons of their own", async () => {
    for (const type of ["searchAd", "newsletter", "socialAd"] as const) expect(await told(type, { type, title: "", files: [], fields: {} })).not.toContain("vouch");
  });
});

describe("every kind of visitor has to be won over", () => {
  const kinds = Object.values(E.KINDS);
  it("owes nothing, takes no polish as proof, and still invents no fault", () => {
    for (const k of kinds) {
      expect([k!.type, k!.study]).toEqual([k!.type, expect.stringContaining("has to earn")]);
      expect(k!.study).toContain("Looking polished proves nothing");
      expect(k!.study).toContain("Never make up a fault");
      expect(k!.study).not.toContain("is a useful answer");
    }
  });
  it("leaves as done only with what they came for", () => {
    for (const k of kinds) expect([k!.type, k!.act.input_schema.properties.leave_reason.description]).toEqual([k!.type, expect.stringContaining("Only someone who got what they came for picks satisfied or task_done")]);
    expect(E.text.study).toContain("Count that step as done, not the whole visit");
  });
  it("rates what they found, not what they hope comes later", () => {
    expect(over("You closed the website.")).toContain("Rate what they found, not what they hope comes later");
    expect(over("You closed the website.")).toContain("The middle of each scale is a normal answer");
    expect(stoppedByStudy(["Next"])).toContain("What you still hadn't found out by then does count");
    expect(stoppedByStudy([])).toBe("");
  });
});

describe("a grade from tougher visitors never stands beside a softer one as if nothing changed", () => {
  const by = (version: number): E.Run => ({ ...structuredClone(run), setup: { ...run.setup, condition: undefined }, engine: { version, prompts: "", models: {} } });
  it("has a scale of its own, with the same letters", () => {
    expect([3, 4, 5, 6].map((v) => E.gradeScale(by(v)))).toEqual([1, 2, 2, 3]);
    expect(E.scorecard(by(6))).toEqual(E.scorecard(by(5)));
    expect(E.method(by(6)).join(" ")).toContain("A rating of 3 of 5 counts as a C");
    expect(E.gradeScale(by(E.ENGINE_VERSION))).toBe(3);
  });
  it("a comparison says so, and only graded-again reports are called that", () => {
    const c = E.compare(by(6), by(5))!;
    expect(c.differences).toContain("visitors who are harder to please");
    expect(c.regraded).toBeUndefined();
    expect(E.compare(by(6), by(3))!.regraded).toBe(true);
    expect(E.compare(by(6), by(6))!.differences).not.toContain("visitors who are harder to please");
  });
});

describe("leaving over lost trust counts as leaving over a problem", () => {
  const all = (version: number, leaveReason: E.Leave): E.Run => { const r = structuredClone(run); for (const v of r.visits) v.leaveReason = leaveReason; return { ...r, setup: { ...r.setup, condition: undefined, goal: undefined }, engine: { version, prompts: "", models: {} } }; };
  const ease = (r: E.Run) => E.scorecard(r)!.scores.find((x) => x.id === "ease")!.value;
  it("in the grade and the counts, from engine 6 on", () => {
    const n = E.completed(run).length;
    expect([5, 6].map((v) => E.stats(all(v, "lost_trust")).friction)).toEqual([0, n]);
    expect(ease(all(5, "lost_trust")) - ease(all(6, "lost_trust"))).toBeCloseTo(40);
    expect(E.groupRows("device", all(6, "lost_trust")).reduce((t, r) => t + r.friction, 0)).toBe(n);
  });
  it("in how serious a problem is", () => {
    const v = E.completed(run)[0]!, by = (version: number) => E.stopped(all(version, "lost_trust"), { ...v, leaveReason: "lost_trust", interview: { ...v.interview!, task_outcome: "partly" } });
    expect([by(5), by(6)]).toEqual([false, true]);
  });
  it("a price that is too high for someone, or no interest, is no fault of the site", () => {
    for (const l of ["too_expensive", "not_for_me", "bored", "satisfied"] as const) expect(E.stats(all(6, l)).friction).toBe(0);
  });
});
