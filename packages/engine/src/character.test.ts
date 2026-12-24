// People who act out of character: a very patient person who leaves at once, say. Their visits count for less.
import { describe, expect, test } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import recorded from "./kinds/website-request.json" with { type: "json" };
import * as E from "./index.ts";
import { characterTag, outOfCharacter, transcript, weightOf, whyOutOfCharacter, type Leave, type Run, type Trait, type Visit } from "./index.ts";
import { asBefore } from "../test/since4.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const base = (raw as any).run as Run, old = (raw as any).previous as Run;
/** Every trait in the middle, so no rule trips unless the test says. */
const middling = Object.fromEntries(E.TRAITS.map((t) => [t, 50])) as Record<Trait, number>;

/** A finished visit by V01's person with the given traits, reason to leave and number of steps. */
function visit(traits: Partial<Record<Trait, number>>, left: Leave, steps: number, nothingHappened = false): Visit {
  const v = structuredClone(base.visits[0]!), step = v.steps[0]!;
  return { ...v, persona: { ...v.persona, ...middling, ...traits }, leaveReason: left, steps: Array.from({ length: steps }, (_, n) => ({ ...step, index: n, nothingHappened })) };
}
const runOf = (...visits: Visit[]): Run => ({ ...structuredClone(base), visits: visits.map((v, n) => ({ ...v, id: `V0${n + 1}` })) });
const why = (v: Visit) => outOfCharacter(runOf(v)).map((o) => o.why);

describe("outOfCharacter", () => {
  test("a very patient person who left out of patience or bored after two screens or fewer", () => {
    expect(why(visit({ patience: 75 }, "ran_out_of_patience", 2))).toEqual(["Very patient, but left after 2 screens."]);
    expect(why(visit({ patience: 90 }, "bored", 1))).toEqual(["Very patient, but left after 1 screen."]);
    expect(why(visit({ patience: 74 }, "bored", 1))).toEqual([]);
    expect(why(visit({ patience: 90 }, "bored", 3))).toEqual([]);
  });
  test("a patient person who left satisfied after one screen isn't flagged", () => {
    expect(why(visit({ patience: 95 }, "satisfied", 1))).toEqual([]);
  });
  test("a person who is hard to frustrate but left frustrated after three screens or fewer", () => {
    expect(why(visit({ frustrationTolerance: 75 }, "frustrated", 3))).toEqual(["Hard to frustrate, but left frustrated after 3 screens."]);
    expect(why(visit({ frustrationTolerance: 75 }, "frustrated", 4))).toEqual([]);
  });
  test("a person very good with technology who left confused without a failed click", () => {
    expect(why(visit({ techSkill: 80 }, "confused", 5))).toEqual(["Very good with technology, but left confused without a failed click."]);
    expect(why(visit({ techSkill: 80 }, "confused", 5, true))).toEqual([]);
    expect(why(visit({ techSkill: 79 }, "confused", 5))).toEqual([]);
  });
  test("a person who doesn't mind prices but left over the price", () => {
    expect(why(visit({ priceSensitivity: 20 }, "too_expensive", 6))).toEqual(["Doesn't mind prices, but left over the price."]);
    expect(why(visit({ priceSensitivity: 21 }, "too_expensive", 6))).toEqual([]);
  });
  test("a person who trusts easily but left over trust", () => {
    expect(why(visit({ trustThreshold: 20 }, "lost_trust", 6))).toEqual(["Trusts easily, but left over trust."]);
    expect(why(visit({ trustThreshold: 21 }, "lost_trust", 6))).toEqual([]);
  });
  test("only the first rule that matches gives the reason", () => {
    expect(why(visit({ patience: 80, frustrationTolerance: 80 }, "bored", 1))).toEqual(["Very patient, but left after 1 screen."]);
  });
  test("names the visit, and skips visits that didn't finish", () => {
    const odd = visit({ trustThreshold: 10 }, "lost_trust", 3), unfinished = { ...odd, status: { failed: { _0: "Claude" } } } as Visit;
    expect(outOfCharacter(runOf(visit({}, "satisfied", 4), odd, unfinished))).toEqual([{ visit: "V02", why: "Trusts easily, but left over trust." }]);
  });
  test("nobody in the examples run is out of character, so its recorded analyst request still holds", () => {
    expect(outOfCharacter(base)).toEqual([]);
    expect(outOfCharacter(old)).toEqual([]);
  });
});

describe("weightOf", () => {
  test("a flagged visit counts half, the rest count fully", () => {
    const w = weightOf(runOf(visit({}, "satisfied", 4), visit({ priceSensitivity: 5 }, "too_expensive", 2)));
    expect([...w]).toEqual([["V01", 1], ["V02", 0.5]]);
  });
});

describe("transcript", () => {
  test("without a note it reads as before", () => {
    const v = base.visits[0]!;
    expect(transcript(v, undefined)).toBe(transcript(v));
    expect(transcript(v)).not.toContain("note:");
  });
  test("a note comes on its own line after the reason they left", () => {
    const lines = transcript(base.visits[0]!, "Trusts easily, but left over trust.").split("\n");
    const left = lines.findIndex((l) => l.startsWith("  left: "));
    expect(lines[left + 1]).toBe("  note: acted out of character (Trusts easily, but left over trust.) Trust this visit less.");
  });
});

describe("the analyst", () => {
  /** The analyst's first request. The answer doesn't matter. */
  const asked = async (run: Run) => {
    const seen: E.Request[] = [];
    const brain: E.Brain = { send: async (r) => { seen.push(structuredClone(r)); throw new Error("recorded"); } };
    await new E.Analyst(brain, "m", new AbortController().signal).analyse(run, run.site!, run.audit!, old.analysis).catch(() => {});
    return seen[0]!;
  };
  test("is told to trust a flagged visit less, with the website test's usual instructions", async () => {
    const run = structuredClone(base), v = run.visits.find((x) => x.id === "V03")!;
    v.persona.priceSensitivity = 10;
    const r = await asked(run), text = JSON.stringify(r.messages);
    expect(asBefore(r.system)).toEqual(recorded.analyse.system);
    expect(text).toContain("acted out of character");
    expect(text).toContain("note: acted out of character (Doesn't mind prices, but left over the price.) Trust this visit less.");
    expect(text.match(/acted out of character/g)).toHaveLength(1);
  });
  test("without flagged visits, the request is the recorded one", async () => {
    expect(asBefore(await asked(base), base.site!.features.filter((f) => f.primary).map((f) => f.name))).toEqual(recorded.analyse);
  });
});

describe("tests of other kinds", () => {
  const asPage = (run: Run): Run => ({ ...run, setup: { ...run.setup, subject: { type: "page", title: "Spring flyer", text: "Come to the fair", files: [], fields: {} } } }) as Run;
  test("the screen-count and failed-click rules are for websites only", () => {
    for (const v of [visit({ patience: 90 }, "bored", 1), visit({ frustrationTolerance: 80 }, "frustrated", 2), visit({ techSkill: 90 }, "confused", 4)]) {
      expect(whyOutOfCharacter(v)).toBeDefined();
      expect(whyOutOfCharacter(v, false)).toBeUndefined();
      expect(outOfCharacter(asPage(runOf(v)))).toEqual([]);
    }
  });
  test("the price and trust rules still apply", () => {
    expect(outOfCharacter(asPage(runOf(visit({ trustThreshold: 10 }, "lost_trust", 2))))).toEqual([{ visit: "V01", why: "Trusts easily, but left over trust." }]);
  });
});

describe("the tag in the replay", () => {
  const odd = visit({ trustThreshold: 10 }, "lost_trust", 2);
  const made = (version?: number, page = false): Run => { const run = runOf(odd); if (version) run.engine = { version, prompts: "", models: {} }; if (page) run.setup = { ...run.setup, subject: { type: "page", title: "Flyer", text: "", files: [], fields: {} } } as Run["setup"]; return run; };
  test("shows only on reports made since people were flagged", () => {
    expect(characterTag(made(), odd)).toBeUndefined();
    expect(characterTag(made(2), odd)).toBeUndefined();
    expect(characterTag(made(3), odd)).toBe("Trusts easily, but left over trust.");
  });
  test("follows the kind of test", () => {
    const quick = visit({ patience: 90 }, "bored", 1), run = made(3, true);
    expect(characterTag(run, quick)).toBeUndefined();
  });
});
