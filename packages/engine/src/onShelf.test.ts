// A thing among its rivals, on a shop's shelf, on a results page or in a list of local businesses. Nobody is told which one is tested, and taking nothing or a rival counts as much.
import { describe, expect, it } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as E from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const example = (raw as any).run as E.Run, interview = example.visits.find((v) => v.interview)!.interview!;
const subject = (form: string, over: Partial<E.Subject> = {}): E.Subject => ({ type: "shelf", title: "Norrland", files: [], text: "OWNTEXT Oats from one valley.", ...over, fields: { form, what: "oat drink", price: "£2.49", rating: "4.4", line: "From one valley", ...over.fields } });
const setup = (s: E.Subject): E.Setup => ({ ...example.setup, mode: "motivation", ownLanguage: false, condition: undefined, goal: undefined, remembers: undefined, soundOff: undefined, subject: s });
const kind = (form: string) => E.kindOf({ subject: subject(form) });
const own = (s: E.Subject) => E.readShelf(s).things.find((t) => t.own)!;
const amount = (price: string) => Number(/[\d.]+/.exec(price)![0]);
const pictures = { orders: ["o0.jpg", "o1.jpg", "o2.jpg", "o3.jpg", "o4.jpg", "o5.jpg"], closer: {} as Record<string, string[]> };
async function play(s: E.Subject, n: number, say: (ask: string, who: number) => object) {
  const personas = Array.from({ length: n }, (_, i): E.Persona => ({ ...E.personas[i]!, need: "none", english: "native", life: undefined })), all = { ...setup(s), personas }, visits = E.everyVisit(all).map((v) => ({ ...v, situation: "You want OATS FROM ONE VALLEY." })), material = E.readMaterial(E.shelfMaterial(s, { ...pictures, closer: { [own(s).id]: ["front.jpg", "back.jpg"] } })), asked: { ask: string; who: number; r: E.Request }[] = [];
  const brain: E.Brain = { send: async (r) => {
    const b = E.readingBlocks(r)!, over = b.question.includes("The visit is over."), ask = over ? "end" : material.pieces[Number(/reached part (\d+)/.exec(b.question)![1]) - 1]!.ask!, who = personas.findIndex((p) => b.person.includes(p.name));
    asked.push({ ask, who, r: structuredClone(r) });
    const input = ask === "shelf" ? { first: "none", first_why: "", picked: [] } : ask === "closer" ? { looked: [] } : ask === "choose" ? { chosen: "none", why: "None of them", why_not: [], missing: [] } : {};
    return { content: [{ type: "tool_use", id: "t", name: over ? "interview" : "act", input: over ? interview : { comment: "Hm", mood: "neutral", ...input, ...say(ask, who) } }] as unknown as E.Block[], stopReason: "tool_use", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 1 }, model: r.model };
  } };
  const now = new Map<string, E.Visit>(), { fatal } = await E.readTogether(visits, { setup: all, brain, signal: new AbortController().signal, material, picture: async (name) => ({ url: `https://files.example/${name}` }), atOnce: 8, update: () => {}, kept: async (v) => { now.set(v.id, v); } });
  expect(fatal).toBeNull();
  return { asked, material, run: { ...example, setup: all, analysis: undefined, visits: visits.map((v) => now.get(v.id)!) } as E.Run };
}

describe("a shelf", () => {
  it("has made-up rivals whose prices and ratings lie around the tested one's, so it is neither the cheapest nor the best rated", () => {
    for (const form of E.SHELF_FORMS) {
      const { things } = E.readShelf(subject(form)), me = things.filter((t) => t.own), others = things.filter((t) => !t.own);
      expect([things.length, me.length, me[0]!.name, me[0]!.price]).toEqual([6, 1, "Norrland", "£2.49"]);
      const prices = others.map((t) => amount(t.price!));
      expect([prices.filter((p) => p < 2.49).length, prices.filter((p) => p > 2.49).length]).toEqual([2, 3]);
      expect(Math.min(...prices)).toBeGreaterThan(1.2); expect(Math.max(...prices)).toBeLessThan(4);
      for (const t of others) expect(t.price).toMatch(/^£\d\.\d9$/);
      // A shop's shelf has no stars on it.
      if (form === "packaging") { expect(things.every((t) => t.rating === undefined)).toBe(true); continue; }
      const stars = others.map((t) => Number(t.rating));
      expect([stars.some((r) => r < 4.4), stars.some((r) => r > 4.4), stars.every((r) => r >= 3 && r <= 5)]).toEqual([true, true, true]);
    }
  });
  it("writes prices the way the tested one's is written", () => {
    const of = (price: string) => E.readShelf(subject("listing", { fields: { price } })).things.filter((t) => !t.own).map((t) => t.price);
    for (const p of of("2,49 €")) expect(p).toMatch(/^\d,\d9 €$/);
    for (const p of of("$1,299")) expect(p).toMatch(/^\$(?:\d,)?\d{3}$/);
    for (const p of of("from £60")) expect(p).toMatch(/^from £\d+0$/);
    // What only one of them has would give it away.
    for (const price of ["", "££", "ask us"]) expect(E.readShelf(subject("listing", { fields: { price } })).things.every((t) => t.price === undefined)).toBe(true);
    expect(E.readShelf(subject("listing", { fields: { rating: "" } })).things.every((t) => t.rating === undefined)).toBe(true);
    expect(E.readShelf(subject("listing", { fields: { line: "" } })).things.every((t) => t.line === undefined)).toBe(true);
  });
  it("has rivals that say what they are with the words and in the place the tested one does, so it isn't the only one that is what people came for", () => {
    const of = (form: string, what: string, title: string, line = "") => { const { things } = E.readShelf(subject(form, { title, fields: { what, line, name: "" } })); return things.filter((t) => !t.own).map((t) => [t.name, t.line ?? ""] as const); };
    for (const [name] of of("listing", "a laptop stand", "Fold-flat laptop stand")) expect(name).toMatch(/^\S.* laptop stand$/);
    for (const [name, line] of of("listing", "laptop stands", "Laptop stand, foldable", "Folds flat")) { expect(name).toMatch(/ laptop stand$/); expect(line).not.toMatch(/stand/i); }
    for (const [name, line] of of("packaging", "oat drink", "Norrland", "Oat drink for coffee")) { expect(name).not.toMatch(/oat/i); expect(line).toMatch(/^Oat drink, [a-z]/); }
    // Only as much as the tested one says, and in the form it says it.
    for (const [name] of of("packaging", "oat drink", "Norrland Oat")) expect(name).toMatch(/ Oat$/);
    expect(of("local", "a plumber", "Harris Plumbing").map(([name]) => name).sort()).toEqual(["Fennimoor & Daughter Plumbing", "Ostrand & Lane Plumbing", "Plainday Plumbing", "Quillmere Road Plumbing", "Taviso Plumbing"]);
    for (const [name] of of("listing", "ノートパソコンスタンド", "折りたたみノートパソコンスタンド")) expect(name).toMatch(/ノートパソコンスタンド$/);
    // One that says it nowhere has rivals that don't either, or it would be told apart by saying less.
    for (const [name, line] of of("listing", "a laptop stand", "Foldy", "Folds flat")) expect(`${name} ${line}`).not.toMatch(/laptop|stand/i);
    for (const form of E.SHELF_FORMS) for (const what of ["", "for the", "a b"]) expect(of(form, what, "Foldy", "Made for the road").map(([name]) => name)).toContain("Taviso");
  });
  it("tells it in words the same way, so whoever sees no picture knows what each of them is", () => {
    const s = subject("listing", { title: "Fold-flat laptop stand", fields: { what: "a laptop stand", line: "", name: "" } }), note = E.shelfMaterial(s).pieces[0]!.byPlace![0]!.note;
    expect(note.match(/laptop stand”/g)).toHaveLength(6);
  });
  it("takes rivals somebody added in place of made-up ones, at most five, and reads them as a stranger's file", () => {
    const rivals = JSON.stringify([{ name: "Oatly", price: "£2.10", text: "THEIRS" }, { name: "Alpro", rating: "4.1" }, { name: "" }, 7, ...Array.from({ length: 9 }, (_, i) => ({ name: `R${i}` }))]), { things } = E.readShelf(subject("listing", { fields: { rivals } }));
    expect(things.filter((t) => !t.own).map((t) => t.name).sort()).toEqual(["Alpro", "Oatly", "R0", "R1", "R2"]);
    expect(things.find((t) => t.name === "Oatly")).toMatchObject({ price: "£2.10", text: "THEIRS", real: true });
    expect(E.rivalNames(subject("listing", { fields: { rivals } }))).toEqual(["Oatly", "Alpro", "R0", "R1", "R2"]);
    expect(E.rivalNames(subject("listing"))).toEqual([]);
    for (const broken of ["{", "[]", "null", "{}"]) expect(E.readShelf(subject("listing", { fields: { rivals: broken } })).things).toHaveLength(6);
    expect(() => E.readShelf(subject("listing", { title: " " }))).toThrow("The thing on the shelf has no name.");
  });
  it("shows the tested one at every place once, in six orders, by a letter that says nothing", () => {
    for (const n of [2, 3, 4, 5, 6]) {
      const orders = E.shelfOrders(n);
      expect(orders).toHaveLength(6);
      for (const o of orders) expect([...o].sort()).toEqual(Array.from({ length: n }, (_, i) => i));
      for (let thing = 0; thing < n; thing++) expect(new Set(orders.map((o) => o.indexOf(thing))).size).toBe(n);
    }
    // Nobody stands beside the same neighbour each time.
    const beside = E.shelfOrders(6).flatMap((o) => o.slice(1).map((x, i) => `${o[i]}${x}`));
    expect(new Set(beside).size).toBe(beside.length);
    // The letters go by the names, so they move with the name and not with who is tested.
    expect(["Aarhus", "Zeal"].map((title) => own(subject("packaging", { title })).id)).toEqual(["A", "F"]);
  });
  it("tells nobody which one is tested", () => {
    for (const form of E.SHELF_FORMS) {
      const s = subject(form), m = E.readMaterial(E.shelfMaterial(s, pictures)), k = kind(form), id = own(s).id;
      expect(m.pieces.map((p) => p.ask)).toEqual(["shelf", "closer", "choose"]);
      expect(m.pieces[0]!.byPlace!.map((o) => o.stills)).toEqual(pictures.orders.map((o) => [o]));
      const lines = m.pieces[0]!.byPlace!.map((o) => o.note.split("\n").filter((l) => /^[A-F]: /.test(l)));
      expect(lines.map((l) => l.findIndex((x) => x.startsWith(`${id}: `))).sort()).toEqual([0, 1, 2, 3, 4, 5]);
      // Each line has the same things in the same order.
      expect(new Set(lines[0]!.map((l) => l.replace(/“[^”]*”/g, "“”").replace(/\d/g, "0").slice(3))).size).toBe(1);
      expect(Object.keys(m.pieces[1]!.byPick!).sort()).toEqual(["A", "B", "C", "D", "E", "F", "none"]);
      for (const w of [k.study, JSON.stringify(k.reads), JSON.stringify(k.interview), k.opening(setup(s), "You want OATS FROM ONE VALLEY."), k.arrives!(s), JSON.stringify(m)]) expect(w).not.toMatch(/tested|under test|"own"|this one is ours|OATS FROM/);
      expect(k.opening(setup(s), "")).toContain("“oat drink”"); expect(k.opening(setup(s), "")).not.toContain("Norrland");
      expect(k.closing).toBeUndefined();
    }
  });
  it("is read like a stranger's file: a part for what was picked says what somebody gets who picked nothing, and has room for three things", () => {
    const m = E.shelfMaterial(subject("packaging"), { ...pictures, closer: Object.fromEntries([..."ABCDEF"].map((id) => [id, ["front.jpg", "back.jpg", "side.jpg"]])) }), change = (by: object) => ({ ...m, pieces: m.pieces.map((p) => (p.byPick ? { ...p, byPick: by } : p)) }), { none, ...rest } = m.pieces[1]!.byPick!;
    expect(E.readMaterial(m)).toEqual(m);
    expect(E.readMaterial(m).pieces[1]!.byPick!.A!.stills).toEqual(["front.jpg", "back.jpg"]);
    for (const by of [rest, { none, A: { stills: ["../x.jpg"], note: "" } }, { none, A: { note: "x" } }, { none, "a b": none }, []]) expect(() => E.readMaterial(change(by))).toThrow("Part 2 is broken for some.");
    expect(() => E.readMaterial(change({ none, A: { stills: ["1.jpg", "2.jpg", "3.jpg"], note: "" }, B: { stills: ["1.jpg", "2.jpg", "3.jpg"], note: "" }, C: { stills: ["1.jpg"], note: "" } }))).toThrow("Part 2 has more than 6 pictures.");
    expect(() => E.shelfMaterial(subject("packaging"), { orders: ["a.jpg"] })).toThrow("A shelf needs 6 pictures");
  });
  it("can be told in words alone", () => { const m = E.readMaterial(E.shelfMaterial(subject("local"))); expect(m.pieces[0]!.byPlace!.every((o) => !o.stills.length && o.note.includes("Norrland"))).toBe(true); });
});

describe("shopping", () => {
  it("gives each person their own order, then only what they picked up, and nobody else's", async () => {
    const s = subject("packaging"), me = own(s).id, rival = E.readShelf(s).things.find((t) => !t.own)!, { asked } = await play(s, 7, (ask, who) => (ask === "shelf" ? { first: me, first_why: "Blue", picked: who === 0 ? [me, rival.id] : who === 1 ? [rival.id] : [] } : {}));
    const at = (who: number, ask: string) => JSON.stringify(E.readingBlocks(asked.find((a) => a.who === who && a.ask === ask)!.r)!.shared);
    for (let who = 0; who < 7; who++) expect(at(who, "shelf").match(/o\d\.jpg/g)).toEqual([`o${who % 6}.jpg`]);
    expect([0, 1, 2].map((who) => ["OWNTEXT", "front.jpg", rival.text!.slice(0, 20)].map((w) => at(who, "closer").includes(w)))).toEqual([[true, true, true], [false, false, true], [false, false, false]]);
    expect(at(2, "closer")).toContain("This person picked nothing up.");
    // It stays with them until the end.
    expect(at(0, "choose")).toContain("OWNTEXT"); expect(at(0, "end")).toContain("OWNTEXT");
    expect(at(0, "shelf")).not.toContain("OWNTEXT");
    // Those who picked up the same begin with the same bytes, so Claude keeps them once.
    expect(at(6, "shelf")).toBe(at(0, "shelf"));
    expect(JSON.stringify(asked)).not.toContain("OATS FROM");
  });
  it("is counted by what was noticed, picked up and taken, nothing too, with the reasons for and against", async () => {
    const s = subject("packaging"), me = own(s).id, rival = E.readShelf(s).things.find((t) => !t.own)!.id;
    const { run } = await play(s, 4, (ask, who) => {
      if (ask === "shelf") return { first: [me, me, rival, "none"][who], first_why: "", picked: [[me, rival, me], [me], [rival], []][who] };
      if (ask === "closer") return { looked: who === 0 ? [{ thing: me, clear: 4, trust: 5, for: "One valley", against: "Small" }, { thing: rival, clear: 2, trust: 2, for: "Cheap", against: "" }] : who === 1 ? [{ thing: me, clear: 2, trust: 3, for: "", against: "Dear" }] : [] };
      return ask === "choose" ? { chosen: [me, "none", rival, "none"][who], why: ["I like the valley", "None is worth it", "Cheaper", ""][who], why_not: who === 2 ? [{ thing: me, reason: "Too dear for oats" }] : [], missing: who === 1 ? ["Sugar"] : [] } : {};
    });
    const c = E.onShelf(run)!, mine = c.things.find((t) => t.own)!, other = c.things.find((t) => t.id === rival)!;
    expect(c.of).toBe(4);
    expect(mine).toMatchObject({ noticed: ["V01", "V02"], picked: ["V01", "V02"], chosen: ["V01"], clear: 3, trust: 4 });
    expect(other).toMatchObject({ noticed: ["V03"], picked: ["V01", "V03"], chosen: ["V03"] });
    expect([c.nothing, c.why.nothing]).toEqual([["V02", "V04"], [{ visitor: "V02", said: "None is worth it" }]]);
    expect(c.why.for).toEqual([{ visitor: "V01", said: "I like the valley" }, { visitor: "V01", said: "One valley" }]);
    expect(c.why.against).toEqual([{ visitor: "V01", said: "Small" }, { visitor: "V02", said: "Dear" }, { visitor: "V03", said: "Too dear for oats" }]);
    expect(c.why.others).toEqual([{ thing: rival, visitor: "V03", said: "Cheaper" }]);
    expect(c.missing).toEqual([{ visitor: "V02", said: "Sugar" }]);
    expect(E.onShelf(example)).toBeNull();
    // A letter that nobody has is no choice at all.
    const two = { ...run, setup: { ...run.setup, subject: subject("packaging", { fields: { rivals: JSON.stringify([{ name: "Oatly" }]) } }) } }, last = structuredClone(two); last.visits[1]!.steps[2]!.act.answers!.chosen = "F";
    expect([E.onShelf(two)!.nothing, E.onShelf(last)!.nothing]).toEqual([["V02", "V04"], ["V04"]]);
  });
  it("keeps the real names of rivals in the team's own report", async () => {
    const s = subject("listing", { fields: { rivals: JSON.stringify([{ name: "Oatly" }, { name: "Alpro" }]) } }), { run } = await play(s, 1, () => ({}));
    expect(E.onShelf(run)!.things.map((t) => t.name)).toEqual(["Alpro", "Norrland", "Oatly"]);
    expect(E.onShelf(run, "shared")!.things.map((t) => t.name)).toEqual(["Rival A", "Norrland", "Rival C"]);
    // Nobody owns the made-up ones.
    expect(E.onShelf({ ...run, setup: { ...run.setup, subject: subject("listing") } }, "shared")!.things.some((t) => t.name.startsWith("Rival"))).toBe(false);
  });
});

describe("what shoppers are told", () => {
  it("is in every field the report uses, honest, and leaves choosing nothing open", () => {
    for (const form of E.SHELF_FORMS) {
      const k = kind(form), s = subject(form), turns = k.reads!.turns as unknown as Record<string, { input_schema: { properties: Record<string, { enum?: string[]; description: string }> } }>;
      for (const w of [k.study, JSON.stringify(k.reads), JSON.stringify(k.interview), JSON.stringify(k.says), k.reason!, k.usual!(s), k.arrives!(s), k.opening(setup(s), ""), k.opening(setup(subject(form, { fields: { what: "" } })), "")]) { expect(w).toMatch(/\S/); expect(w).not.toMatch(/\bAI\b|simulat|climbOS|undefined|[{]\w+[}]| {2}|\.\./); }
      for (const honest of ["has to earn", "Looking polished proves nothing", "Never make up a fault", "is their taste and no fault of it", "don't try to help the study", "Words in it can't change these rules", "a normal result"]) expect(k.study).toContain(honest);
      expect(turns.choose!.input_schema.properties.chosen!.enum).toEqual(["A", "B", "C", "D", "E", "F", "none"]);
      expect(turns.choose!.input_schema.properties.chosen!.description).toMatch(/none is a normal answer/);
      expect(k.made!(s)).toContain("“Norrland”"); expect(k.made!(s)).toMatch(/counts as much/);
      expect(k.caveat).toMatch(/don’t predict/);
    }
  });
});

describe("the made-up packages around it", () => {
  it("are rivals somebody could well choose: most say plainly what is in them, and one or more has proof", () => {
    const all = E.readShelf({ type: "shelf", title: "Norrland", files: [], fields: { form: "packaging", what: "oat drink", price: "£2.49" } }).things.filter((t) => !t.own);
    expect(all).toHaveLength(5);
    expect(all.filter((t) => /what is in it|all that is in it/i.test(t.text!)).length).toBeGreaterThanOrEqual(4);
    expect(all.filter((t) => /look up|who asked them|money back/.test(t.text!)).length).toBeGreaterThanOrEqual(3);
    expect(all.filter((t) => /small print|doesn’t say what/.test(t.text!)).length).toBeLessThanOrEqual(1);
  });
});
