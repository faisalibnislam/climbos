// Visitors can't hear a page, so they are told when it plays sound, and a report may say so.
import { describe, expect, it } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as E from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (raw as any).run as E.Run, signal = new AbortController().signal, one = run.visits.find((v) => v.interview && v.steps.length)!;
const act = { action: "click", comment: "Go", count: 1, issue: "", leave_reason: "not_leaving", mood: "interested", target: "Go", text: "", x: 5, y: 5 }, leave = { ...act, action: "leave", leave_reason: "not_for_me" };
/** Plays a visit in which each press gives one of these events, and returns what the visitor was told after each, and the visit. */
const played = (...events: Events) => playedBy({}, ...events);
type Events = Partial<ReturnType<E.Browser["takeEvents"]>>[];
async function playedBy(who: { id?: string; need?: E.Need; soundOff?: boolean }, ...events: Events) {
  let n = 0, k = 0, person = ""; const told: string[] = [];
  const brain: E.Brain = { send: async (r) => {
    const end = JSON.stringify(r.messages.at(-1)), over = end.includes("The visit is over."); told.push(end); person = JSON.stringify(r.system);
    return { content: [{ type: "tool_use", id: `t${++n}`, name: over ? "interview" : "act", input: over ? one.interview : n > events.length ? leave : act }] as unknown as E.Block[], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model };
  } };
  const browsers: E.Browsers = async (device) => ({
    device, crashed: false, open: async () => 1, picture: async () => ({ jpeg: new Uint8Array([1]), grey: new Uint8Array(1) }), state: async () => ({ url: "https://a.example/", title: "A", y: 0, height: 1, view: 1, textLength: 1 }), scroll: async () => {}, click: async () => null, hover: async () => {}, options: async () => [],
    settle: async () => 0, takeEvents: () => ({ stopped: null, dialog: null, loadError: null, ...events[k++] }), close: async () => {},
  }) as unknown as E.Browser;
  let visit: E.Visit = { ...one, id: who.id ?? "V01", ...(who.soundOff ? { soundOff: true } : {}), persona: { ...one.persona, need: who.need ?? "none" }, steps: [] };
  await E.playVisit(visit, { setup: { ...run.setup, ownLanguage: false, condition: undefined, goal: undefined }, brain, browsers, signal, save: async () => {}, update: (v) => { visit = v; } });
  return { told: told.slice(1), visit, person };
}
/** What the report's writer is told. */
const writer = async (visits = run.visits) => {
  let r: E.Request | undefined;
  await new E.Analyst({ send: async (q) => { r = q; throw new Error("recorded"); } }, "m", signal).analyse({ ...run, visits }, run.site!, run.audit!).catch(() => {});
  return { rules: String(r!.system[0]!.text), material: JSON.stringify(r!.messages) };
};

describe("sound a page plays", () => {
  it("is told once when it starts and once when it stops, and kept with the step", async () => {
    const { told, visit } = await played({ sound: "on" }, { sound: "on" }, { sound: "off" }, {});
    expect(told.slice(0, 4).map((t) => [t.includes("The page has started playing sound."), t.includes("The sound has stopped.")])).toEqual([[true, false], [false, false], [false, true], [false, false]]);
    expect(visit.steps.map((s) => s.sound)).toEqual(["on", undefined, "off", undefined, undefined]);
  });
  it("means that the press did something", async () => { expect((await played({ sound: "on" })).visit.steps[0]!.nothingHappened).toBe(false); });
  it("may be reported, and the record says when it started", async () => {
    const { rules, material } = await writer(run.visits.map((v, i) => (i ? v : { ...v, steps: v.steps.map((s, k) => (k ? s : { ...s, sound: "on" as const })) })));
    expect(rules).not.toContain("Sound is off");
    expect(rules).toContain("sound that nobody asked for is a problem of the website");
    expect(material).toContain("the page started playing sound");
  });
  it("is described in the method: from engine 7 visitors knew of it", () => {
    const by = (version: number) => E.method({ ...run, engine: { version, prompts: "", models: {} } }).join(" ");
    expect(by(6)).toContain("The sound was off");
    expect(by(7)).toContain("Visitors were told when a page played sound, but couldn’t hear it");
    expect(by(8)).toContain("About half of the visitors had their sound on. They were told when a page played sound");
    expect(E.ENGINE_VERSION).toBe(10);
  });
  it("a stopped button is one press done, not a visit that went well", async () => {
    expect((await played({ stopped: "Next" })).told[0]).toContain("The study stops it here, so count that press as done.");
  });
});

// Many people browse with their sound off. When all 25 visitors had it on, music became the worst problem of evileyeremedy.com (2026-12-27).
describe("about half of the visitors have their sound on", () => {
  /** Women and men take turns, as in the owner's own group: with every second person's sound off, all 13 women had it on and none of the 12 men (2026-12-27). */
  const turns = (n: number) => Array.from({ length: n }, (_, i): E.Persona => ({ ...E.personas[i % E.personas.length]!, id: `P${i}`, gender: i % 2 ? "Man" : "Woman", need: "none", device: i % 5 < 2 ? "phone" : "desktop" }));
  const gap = (people: E.Persona[], of: (p: E.Persona, n: number) => boolean) => { const off = E.soundOffIn(people), all = people.map((_, n) => n).filter((n) => of(people[n]!, n)); return Math.abs(all.length - 2 * all.filter((n) => off.has(n)).length); };
  it("in a group of any size", () => { for (const n of [2, 3, 5, 10, 25, 50, 250]) expect(gap(turns(n), () => true)).toBeLessThanOrEqual(1); expect(E.soundOffIn(turns(1)).size).toBe(0); });
  it.each([["turns", turns(25)], ["the built-in people", E.personas.slice(0, 25)], ["all built-in people", E.personas]] as const)("evenly among women and men, phones and computers, young and old, and those ready to buy: %s", (_, people) => {
    const them = [...people];
    for (const of of [(p: E.Persona) => p.gender === "Woman", (p: E.Persona) => p.gender === "Man", (p: E.Persona) => p.device === "phone", (p: E.Persona) => p.device === "desktop", (p: E.Persona) => p.age < 45, (p: E.Persona) => p.age >= 45, ...["ready", "deciding", "curious"].map((m) => (_p: E.Persona, n: number) => E.mindOf(n) === m)]) expect(gap(them.map((p) => (p.need === "screenReader" ? { ...p, need: "none" as const } : p)), of)).toBeLessThanOrEqual(3);
  });
  it("the same people every time", () => { expect([...E.soundOffIn(turns(25))]).toEqual([...E.soundOffIn(structuredClone(turns(25)))]); });
  it("in no time, for the largest group", () => { const t = performance.now(); E.soundOffIn(turns(250)); expect(performance.now() - t).toBeLessThan(1500); });
  it("and everyone who uses a screen reader, since they listen to it", () => { expect(E.soundOffIn(turns(20).map((p) => ({ ...p, need: "screenReader" as const }))).size).toBe(0); });
  it("a retest says itself whose sound is off, so whoever was bothered can be bothered again", () => {
    const people = turns(6);
    expect([...E.soundOffIn(people, { soundOff: [] })]).toEqual([]);
    expect([...E.soundOffIn(people, { soundOff: ["P1", "P4"] })]).toEqual([1, 4]);
  });
  it("is settled before anyone sets off, on a website and nowhere else", () => {
    const of = (setup: E.Setup) => { const visits = E.everyVisit(setup); E.settleSound(visits, setup); return visits.filter((v) => v.soundOff).length; };
    const setup = { ...run.setup, personas: turns(10) };
    expect(of(setup)).toBe(5);
    expect(of({ ...setup, subject: { type: "newsletter", title: "News", files: [], fields: {} } })).toBe(0);
  });
  it("someone with it off isn't told of any, and the press still did something", async () => {
    const { told, visit } = await playedBy({ soundOff: true }, { sound: "on" }, { sound: "off" }, {});
    expect(told.slice(0, 2).join()).not.toMatch(/playing sound|sound has stopped|Nothing seems/i);
    expect(visit.soundOff).toBe(true);
    expect([visit.steps[0]!.sound, visit.steps[0]!.nothingHappened]).toEqual(["on", false]);
  });
  it("in a whole test, and in its second group", async () => {
    const personas = turns(6), setup: E.Setup = { ...run.setup, mode: "blind", ownLanguage: false, condition: undefined, goal: undefined, personas, confirm: { personas: turns(4) } };
    const fresh: E.Run = { ...structuredClone(run), setup, analysis: undefined, engine: undefined, confirm: undefined, visits: E.everyVisit(setup) };
    let n = 0;
    const played = await new E.RunEngine(fresh, {
      brain: { send: async (r) => { if (r.job !== "visitors") throw new Error("enough"); const over = JSON.stringify(r.messages.at(-1)).includes("The visit is over."); return { content: [{ type: "tool_use", id: `t${++n}`, name: over ? "interview" : "act", input: over ? one.interview : leave }] as unknown as E.Block[], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model }; } },
      browsers: (async (device: E.Device) => ({ device, crashed: false, open: async () => 1, picture: async () => ({ jpeg: new Uint8Array([1]), grey: new Uint8Array(1) }), state: async () => ({ url: "https://a.example/", title: "A", y: 0, height: 1, view: 1, textLength: 1 }), settle: async () => 0, options: async () => [], takeEvents: () => ({ stopped: null, dialog: null, loadError: null }), close: async () => {} })) as unknown as E.Browsers,
      audit: async () => { throw new Error("already checked"); }, store: { run: async () => {}, visit: async () => {}, image: async () => {} },
    }).play();
    expect(played.visits.map((v) => !!v.interview)).toEqual(Array(6).fill(true));
    expect(played.visits.filter((v) => v.soundOff)).toHaveLength(3);
    expect(played.confirm!.visits.filter((v) => v.soundOff)).toHaveLength(2);
  });
  it("someone with it off knows, so a page's sound icon doesn't fool them", async () => {
    expect((await playedBy({ soundOff: true }, {})).person).toContain("Your sound is off, so you hear nothing a page plays.");
    expect((await playedBy({}, {})).person).not.toContain("Your sound is off");
  });
  it("the report says so beside someone who missed the sound, and beside nobody else", () => {
    const v = run.visits[0]!, on = { ...v.steps[0]!, sound: "on" as const };
    expect([E.missedSound({ soundOff: true, steps: [on] }), E.missedSound({ soundOff: true, steps: v.steps }), E.missedSound({ steps: [on] })]).toEqual([true, false, false]);
  });
  it("the report's writer knows who couldn't notice it, and never counts them", async () => {
    const { rules, material } = await writer(run.visits.map((v, i) => ({ ...v, ...(i ? {} : { soundOff: true }), steps: v.steps.map((s, k) => (k ? s : { ...s, sound: "on" as const })) })));
    const heard = run.visits.filter((v) => E.completed(run).includes(v)).length - 1;
    expect(material.match(/\| the page started playing sound/g)).toHaveLength(heard);
    expect(material.match(/Sound: off\./g)).toHaveLength(1);
    expect(rules).toContain("never list someone whose sound was off under a problem with sound");
  });
});
