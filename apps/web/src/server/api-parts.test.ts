// What a program reads of a test that was met part by part: who stayed, what was counted, and prices with what they can't tell. Nothing here reaches the cloud or Claude.
import { beforeEach, describe, expect, test, vi } from "vitest";
import * as T from "../../../../packages/engine/test/idea-reports";
import { article, film, novel } from "../../../../packages/engine/test/reading-reports";
import { short, song } from "../../../../packages/engine/test/media-reports";
import { READ_KINDS, type Run, type SubjectType } from "@climbos/engine";
import { API_EXAMPLES } from "@/lib/api-examples";

const cloud = vi.hoisted(() => ({ row: null as object | null }));
vi.mock("server-only", () => ({}));
vi.mock("./cloud", async (orig) => ({ ...(await orig<typeof import("./cloud")>()), cloud: async (fn: string) => (fn === "runs.get" ? cloud.row : fn === "runs.list" ? [cloud.row] : null) }));
const { get, list, read, withMoney } = await import("./api"), { resultOf } = await import("./tests");
const who = { token: "t", source: "mcp" as const };
const row = (run: Run) => ({ uuid: "u1", host: "larkfield.example", status: "finished", subject: run.setup.subject!.type, headline: run.analysis!.headline, done: run.visits.length, visitors: run.visits.length, date: 1, updatedAt: 1, charged: 0, limit: 0, score: null, body: JSON.stringify({ ...run, visits: [] }), visits: run.visits.map((v) => ({ visit: v.id, body: JSON.stringify(v) })) });
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const of = async (run: Run): Promise<Any> => { cloud.row = row(run); return (await get(who, "u1")).result; };
beforeEach(() => { cloud.row = null; });

describe("the money an idea is priced in", () => {
  test("is dollars or the money on the list unless a program names one, as in the form, and everybody's own only when it asks", () => {
    const money = (text: string, currency?: string) => withMoney({ type: "idea", text, files: [], fields: { form: "pricing", ...(currency === undefined ? {} : { currency }) } }).fields!.currency;
    expect([money("Solo: $12 a month"), money("Bread at your door"), money("Solo: 12 € a month"), money("£9 each"), money("Solo: $12", "EUR"), money("Solo: $12", "own"), money("Solo: $12", "Own ")]).toEqual(["USD", "USD", "EUR", "GBP", "EUR", undefined, undefined]);
    expect(withMoney({ type: "look", files: [], fields: { form: "slogan" } }).fields).toEqual({ form: "slogan" });
  });
});

describe("a story, a film or a song", () => {
  test("says who was still there at each part, and why the others stopped, in their words", async () => {
    const { run, material } = novel(), r = await of(run), s = r.who_stayed;
    expect([s.people, s.got_to_the_end, s.parts.length]).toEqual([10, 4, 12]);
    expect(s.parts.map((p: Any) => p.still_there)).toEqual([10, 10, 9, 8, 6, 5, 5, 5, 5, 4, 4, 4]);
    const v = run.visits[1]!, comment = v.steps.find((x) => x.part === 2)!.act.comment;
    expect(s.parts[1]).toMatchObject({ number: 2, title: run.work!.parts[1]!.title, stopped: [{ visitor: "V02", why: expect.any(String), said: comment }], want_to_go_on: expect.any(Number), mood: expect.any(Number) });
    expect(r.note).toMatch(/don’t predict sales/);
    // The book itself stays where it is: a part has a title here and never its text. A finding and a free check quote a sentence, as they do in the report.
    const { analysis: _, technical: __, ...rest } = r;
    for (const p of material.pieces) expect(JSON.stringify(rest)).not.toContain(p.text.trim().slice(0, 30));
  });
  test("says that nobody heard the sound, and names whoever got to the end as that", async () => {
    for (const { run } of [short(), song()]) expect((await of(run)).note).toContain("They didn’t hear it.");
    cloud.row = row(novel().run);
    const people = (await read(who, "u1")).result.people as { id: string; left_because?: string }[];
    expect(people.find((p) => p.id === "V03")!.left_because).toBe("Got to the end");
  });
});

describe("what is counted", () => {
  test("a look: what was left of it, and no line of who stayed", async () => {
    const r = await of(T.logo().run);
    expect(r).not.toHaveProperty("who_stayed");
    expect(r.no_grade).toMatch(/^No grade:/);
    expect(r.numbers).toHaveLength(3); expect(r.numbers[1]).toMatchObject({ what: expect.any(String), people: expect.any(Number), of: 10 });
    expect(r.glance).toMatchObject({ kept_the_name: { people: expect.any(Array), others_said: expect.any(Array) }, words: expect.arrayContaining([{ word: "cold", people: expect.any(Array) }]) });
    const n = await of(T.name().run);
    expect(n.glance.meanings_to_check[0]).toMatchObject({ language: "Portuguese", visitor: expect.any(String) });
    // Nobody can leave a look, so nobody has a reason to.
    cloud.row = row(T.logo().run);
    for (const p of (await read(who, "u1")).result.people) expect(p).not.toHaveProperty("left_because");
  });
  test("an idea and a price list: counts, and prices as ranges that predict nothing", async () => {
    const r = await of(T.idea().run), p = await of(T.pricing().run);
    expect(Object.keys(r.idea)).toEqual(["have_this_trouble", "use_now", "would_change_to_it", "worries", "missing"]);
    expect(p.pricing.plans[0]).toMatchObject({ plan: expect.any(String), people: expect.any(Array) });
    for (const x of [r, p]) {
      expect(x.prices.note).toBe("Simulated people don’t predict what real people pay.");
      expect(x.prices.ranges[0]).toMatchObject({ currency: "USD", for: "month", good_value: { low: expect.any(Number), middle: expect.any(Number), high: expect.any(Number) }, too_expensive: { low: expect.any(Number) } });
    }
  });
  test("a shelf: its counts, with the real rivals by their letter, wherever they are named", async () => {
    const { run } = T.rivals(), r = await of(run), all = JSON.stringify(await get(who, "u1")) + JSON.stringify(await read(who, "u1")) + JSON.stringify(await list(who, {}));
    expect(r.shelf.things.map((t: Any) => t.name).sort()).toEqual(["Norrland", expect.stringMatching(/^Rival [A-F]$/), expect.stringMatching(/^Rival [A-F]$/)]);
    expect(r.shelf.things.filter((t: Any) => t.yours).map((t: Any) => t.name)).toEqual(["Norrland"]);
    expect(r.shelf.things[0]).toMatchObject({ saw_it_first: expect.any(Array), picked_it_up: expect.any(Array), chose_it: expect.any(Array) });
    expect(all).not.toMatch(/Oatsworth|Dale’s/);
    // Inside the app the team reads its rivals' names.
    expect(JSON.stringify(resultOf(cloud.row as never))).toContain("Oatsworth");
  });
});

test("no answer holds what a test cost climbOS, a price of a model or who listens", async () => {
  for (const make of [...Object.values(T.FORMS), novel, film, short, song]) {
    cloud.row = row(make().run);
    const said = JSON.stringify(await read(who, "u1"));
    expect(said).not.toMatch(/"spent"|"spendLimit"|gemini|google|claude-|anthropic/i);
  }
});
test("an older kind of test reads as before", async () => {
  const run = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default.run as unknown as Run;
  cloud.row = { ...row({ ...run, setup: { ...run.setup, subject: { type: "page", title: "x", files: [], fields: {} } } }), subject: null, body: JSON.stringify({ ...run, visits: [] }) };
  expect(Object.keys((await get(who, "u1")).result)).toEqual(["site", "quick_check", "mode", "task", "visitors", "finished", "analysis", "technical", "failure"]);
});

describe("the answers in the documentation", () => {
  /** Whether both have the same fields of the same kind all the way down. A list is compared by its first of each. */
  const fits = (said: any, real: any, at = ""): string[] => { // eslint-disable-line @typescript-eslint/no-explicit-any
    if (said === null || real === null || said === undefined) return [];
    if (Array.isArray(said) || Array.isArray(real)) return Array.isArray(said) && Array.isArray(real) ? (said.length && real.length ? fits(said[0], real.find((x) => !(x?.stopped && !x.stopped.length)) ?? real[0], `${at}[]`) : []) : [`${at} is no list`];
    if (typeof said !== "object" || typeof real !== "object") return typeof said === typeof real ? [] : [`${at} is a ${typeof real}`];
    return [...new Set([...Object.keys(said), ...Object.keys(real)])].flatMap((k) => (k === "first_look" ? [] : !(k in said) ? [`${at}.${k} isn't told`] : !(k in real) ? [`${at}.${k} isn't in the answer`] : fits(said[k], real[k], `${at}.${k}`)));
  };
  /** A finished test of each. Where nobody made one by hand, another that reads the same way stands for it. */
  const REAL: Record<string, () => { run: Run }> = { story: novel, script: film, videoScript: film, article, speech: film, video: short, song, spoken: song, audioAd: song, look: T.name, idea: T.idea, shelf: T.rivals };
  test.each(Object.entries(API_EXAMPLES))("%s: has every field that the API gives, and no other", async (type, { answer }) => {
    const { run } = REAL[type]!(), form = type === run.setup.subject!.type ? run.setup.subject!.fields.form! : "", r = await of({ ...run, setup: { ...run.setup, subject: { ...run.setup.subject!, type: type as Exclude<SubjectType, "website">, fields: { ...run.setup.subject!.fields, form } } } });
    const own = Object.fromEntries(Object.entries(r).filter(([k]) => !["site", "quick_check", "mode", "task", "visitors", "finished", "analysis", "technical", "failure", "no_grade", "note"].includes(k)));
    expect(fits(answer, own)).toEqual([]);
  });
  test("there is one for each type that is met part by part", () => { expect(Object.keys(API_EXAMPLES).sort()).toEqual([...READ_KINDS].sort()); });
});
