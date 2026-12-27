// Where someone lives and what they observe: who is told what, and what nobody is ever told.
import { describe, expect, it } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as E from "./index.ts";

const plain = E.personas[0]!;
const life: E.Life = { place: "village", region: "Sylhet", home: "with a partner and two children", net: "slow", schooling: "vocational", pays: ["bKash", "cash on delivery"], speaks: ["Hindi"], faith: "Muslim",
  habits: { food: "You don't eat pork or drink alcohol.", public: "You want better roads before new airports." } };
const nadia: E.Persona = { ...plain, life };
/** A quick look is among them for the languages people speak, since a name can mean something else there, and an idea and a shelf because of what people earn, own and pay with. */
const HOMES = ["website", "page", "prototype", "appListing", "productEmail", "searchAd", "look", "idea", "shelf"];
const kinds = Object.values(E.KINDS) as E.Kind[];

describe("a person's life", () => {
  it("someone without one is told what they always were, in every kind and about every topic", () => {
    for (const k of kinds) expect(E.person(plain, "phone", k.wants, k, E.TOPICS)).toBe(E.person(plain, "phone", k.wants, k));
  });
  it("home and payment are told where they matter, and nowhere else", () => {
    for (const k of kinds) {
      const text = E.person(nadia, "phone", k.wants, k), home = text.split("\n").filter((l) => l.startsWith("- Home: "));
      expect([k.type, home]).toEqual([k.type, HOMES.includes(k.type) ? ["- Home: You live in Sylhet, in a village, with a partner and two children. Online, you pay with bKash or cash on delivery. You also speak Hindi."] : []]);
    }
  });
  it("a habit is told only when the test is about its topic", () => {
    const told = (topics?: E.Topic[]) => E.person(nadia, "phone", [], E.KINDS.website, topics);
    for (const topics of [undefined, [], ["money"]] as (E.Topic[] | undefined)[]) expect(told(topics)).not.toMatch(/pork|airports/);
    expect(told(["food"])).toContain("- Food: You don't eat pork or drink alcohol."); expect(told(["food"])).not.toContain("airports");
    expect(told(["public", "food"])).toContain("- Public life: You want better roads before new airports.");
  });
  it("religion and schooling are never told, whatever the test", () => {
    for (const k of kinds) expect(E.person(nadia, "phone", k.wants, k, E.TOPICS)).not.toMatch(/muslim|religio|vocational|school/i);
  });
  it("a region that says what kind of place it is isn't told twice", () => {
    expect(E.person({ ...plain, life: { ...life, region: "a village near Nnewi" } }, "phone", [], E.KINDS.website)).toContain("You live in a village near Nnewi, with a partner and two children.");
  });
  it("one way to pay, no languages, nobody else at home", () => {
    const text = E.person({ ...plain, life: { place: "metropolis", region: "Dhaka", home: "alone", net: "fast", schooling: "degree", pays: ["Nagad"] } }, "phone", [], E.KINDS.website);
    expect(text).toContain("- Home: You live in Dhaka, in a very large city, alone. Online, you pay with Nagad.\n");
  });
});
describe("what a test is about", () => {
  const asked: { schema?: unknown }[] = [];
  const analyst = (answer: object) => new E.Analyst({ send: async (r: { schema?: unknown }) => { asked.push(r); return { content: [{ type: "text", text: JSON.stringify(answer) }], stopReason: "end_turn", usage: {} }; } } as never, "m", new AbortController().signal);
  const site = { name: "Shop", purpose: "Sells sweets.", audience: "Families", features: [{ name: "See prices", primary: true }] }, pages = { pages: [{ url: "https://a.example/", title: "Shop", text: "Sweets" }] } as never;
  const run = (answer: object, topics?: boolean) => analyst(answer).profile(pages, new Uint8Array([1]), new Uint8Array([2]), E.KINDS.website as E.Kind, undefined, topics);
  it("is asked only for people who have habits, and the usual question stays as it was", async () => {
    expect(await run(site)).toEqual(site); expect(JSON.stringify(asked[0])).not.toContain("topics");
    expect(await run({ ...site, topics: ["food", "food"] }, true)).toEqual({ ...site, topics: ["food"] }); expect(JSON.stringify(asked[1]!.schema)).toContain("topics");
    expect(await run({ ...site, topics: [] }, true)).toEqual({ ...site, topics: [] });
  });
});

describe("the same habits, asked later and compared", () => {
  const run = (topics?: E.Topic[]) => { const r = structuredClone(raw.run) as unknown as E.Run; r.setup.personas = r.setup.personas.map((p) => ({ ...p, life })); r.visits = r.visits.map((v) => ({ ...v, persona: { ...v.persona, life } })); r.site = { ...r.site!, ...(topics ? { topics } : {}) }; return r; };
  it("someone asked afterwards still knows the habit they acted on", async () => {
    for (const [topics, told] of [[["food"], true], [undefined, false]] as [E.Topic[] | undefined, boolean][]) {
      const r = run(topics); let system = "";
      await E.askVisitor({ send: async (q: object) => { system = JSON.stringify((q as { system: unknown }).system); return { content: [{ type: "text", text: JSON.stringify({ answer: "Yes." }) }], stopReason: "end_turn", usage: {} }; } } as never, "m", r, r.visits.find((v) => v.interview)!, [], "Why?", new AbortController().signal);
      expect(system.includes("don't eat pork")).toBe(told);
    }
  });
  it("a comparison says when people were told other habits, and only when someone had one", () => {
    expect(E.compare(run(["food"]), run(["food"]))!.differences).toEqual([]);
    expect(E.compare(run(["food"]), run([]))!.differences).toEqual(["habits told about different topics"]);
    expect(E.compare(run(["food"]), run(["food", "money"]))!.differences).toEqual([]);
    expect(E.versusFigures(run(["food"]), run([]), "versions")).toContain(E.HABITS_DIFFER); expect(E.versusFigures(run(["food"]), run(["food"]), "versions")).not.toContain(E.HABITS_DIFFER);
  });
});
