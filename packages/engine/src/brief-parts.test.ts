import { describe, expect, it } from "vitest";
import { BRIEF, briefTold, DRAFTED, dropHeard, hearPart, keepsRules, mergeDraft, MOST_PART, settleHeard, settlePart, typedPart, type Brief, type Drafted, type Heard } from "./brief-parts.ts";

const page = "https://shop.example/", said = (text: string, quote = text): Drafted => ({ text, from: { url: page, quote } });

describe("a draft over a brief", () => {
  it("fills an empty brief and says where each line came from", () => {
    expect(mergeDraft({}, { sells: said("Bracelets") })).toEqual({ sells: { text: "Bracelets", by: "site", from: { url: page, quote: "Bracelets" } } });
  });
  it("replaces lines nobody touched, and drops one the website no longer has", () => {
    const old: Brief = { sells: { text: "Rings", by: "site", from: { url: page, quote: "Rings" } }, proof: { text: "500 reviews", by: "site", from: { url: page, quote: "500 reviews" } } };
    expect(mergeDraft(old, { sells: said("Bracelets") })).toEqual({ sells: { text: "Bracelets", by: "site", from: { url: page, quote: "Bracelets" } } });
  });
  it("keeps what a person wrote and only suggests beside it", () => {
    const old: Brief = { sells: { text: "Charms, made by hand", by: "person" }, goal: { text: "Buy one", by: "person" } };
    expect(mergeDraft(old, { sells: said("Bracelets") })).toEqual({ sells: { text: "Charms, made by hand", by: "person", suggested: said("Bracelets") }, goal: { text: "Buy one", by: "person" } });
  });
  it("suggests nothing that says the same", () => {
    expect(mergeDraft({ sells: { text: "Hand-made  Bracelets.", by: "person" } }, { sells: said("hand-made bracelets") }).sells).toEqual({ text: "Hand-made  Bracelets.", by: "person" });
  });
  it("takes an old suggestion away when the website no longer has it", () => {
    expect(mergeDraft({ sells: { text: "Charms", by: "person", suggested: said("Rings") } }, {}).sells).toEqual({ text: "Charms", by: "person" });
  });
  it("leaves a line empty that a person emptied, with a suggestion", () => {
    expect(mergeDraft({ tone: { text: "", by: "person" } }, { tone: said("Warm") }).tone).toEqual({ text: "", by: "person", suggested: said("Warm") });
  });
  it("changes neither of the two it was given", () => {
    const old: Brief = { sells: { text: "Charms", by: "person" } }, before = structuredClone(old); mergeDraft(old, { sells: said("Rings") }); expect(old).toEqual(before);
  });
});

describe("what a person does", () => {
  const drafted: Brief = { sells: { text: "Rings", by: "site", from: { url: page, quote: "Rings" } } };
  it("makes the line theirs, without the page it came from", () => { expect(typedPart(drafted, "sells", "  Rings and charms ")).toEqual({ sells: { text: "Rings and charms", by: "person" } }); });
  it("changes nothing when the words are the same", () => { expect(typedPart(drafted, "sells", "Rings ")).toBe(drafted); expect(typedPart({}, "tone", " ")).toEqual({}); });
  it("keeps the suggestion while they write their own", () => { expect(typedPart({ tone: { text: "", by: "person", suggested: said("Warm") } }, "tone", "Plain").tone).toEqual({ text: "Plain", by: "person", suggested: said("Warm") }); });
  it("uses a suggestion with the page it came from, or ignores it", () => {
    const b: Brief = { tone: { text: "Plain", by: "person", suggested: said("Warm") } };
    expect(settlePart(b, "tone", true)).toEqual({ tone: { text: "Warm", by: "site", from: { url: page, quote: "Warm" } } }); expect(settlePart(b, "tone", false)).toEqual({ tone: { text: "Plain", by: "person" } }); expect(settlePart(drafted, "sells", true)).toBe(drafted);
  });
});

describe("the brief as critics are told it", () => {
  it("has the filled parts under their titles, in the usual order", () => {
    expect(briefTold({ goal: { text: "Buy a bracelet", by: "person" }, sells: { text: "Bracelets", by: "site" }, tone: { text: "", by: "person", suggested: said("Warm") } })).toBe("What you sell: Bracelets\nMain goal: Buy a bracelet");
    expect(briefTold({})).toBe(""); expect(briefTold({ tone: { text: " ", by: "person" } })).toBe("");
  });
  it("has ten lines of its own, each with something to ask", () => { expect(BRIEF.map((p) => p.id)).toEqual(["sells", "for", "notFor", "instead", "why", "objections", "proof", "tone", "goal", "rules"]); expect(BRIEF.every((p) => p.title && p.asks)).toBe(true); expect(MOST_PART).toBe(600); });
});

describe("rules we keep", () => {
  it("are the owner's alone: a draft never fills them in, and what they wrote outlives one", () => {
    expect(DRAFTED.map((p) => p.id)).not.toContain("rules"); expect(DRAFTED).toHaveLength(9); const old: Brief = { rules: { text: "We never discount", by: "person" } }; expect(mergeDraft(old, { sells: said("Rings") }).rules).toEqual(old.rules); expect(mergeDraft({}, { sells: said("Rings") }).rules).toBeUndefined();
  });
  it("stand last in what critics are told, and a brief without them says so", () => { const told = briefTold({ rules: { text: "We never discount\nWe answer everybody", by: "person" }, goal: { text: "Buy", by: "person" } }); expect(told).toBe("Main goal: Buy\nRules we keep: We never discount\nWe answer everybody"); expect(keepsRules(told)).toBe(true); expect(keepsRules(briefTold({ goal: { text: "Buy", by: "person" } }))).toBe(false); expect(keepsRules(undefined)).toBe(false); });
});

describe("what customers said, beside a part", () => {
  const line = (text: string, quote = text): Heard => ({ text, quote, work: "w1" }), old: Brief = { objections: { text: "Too dear", by: "person" } };
  it("waits beside what stands there, once, and changes nothing by itself", () => {
    const b = hearPart(old, "objections", line("They ask about rain")); expect(b.objections).toEqual({ text: "Too dear", by: "person", heard: [line("They ask about rain")] }); expect(briefTold(b)).toBe(briefTold(old));
    expect(hearPart(b, "objections", line("they ask  about rain."))).toBe(b); expect(hearPart(old, "objections", line("Too dear."))).toBe(old);
  });
  it("beside an empty part it doesn't make the part a person's", () => { const b = hearPart({}, "why", line("Warm")); expect(briefTold(b)).toBe(""); expect(mergeDraft(b, { why: said("Light") }).why).toEqual({ text: "Light", by: "site", from: { url: page, quote: "Light" }, heard: [line("Warm")] }); });
  it("outlives a new draft and what somebody types", () => {
    const b = hearPart(old, "objections", line("Rain")); expect(mergeDraft(b, {}).objections?.heard).toHaveLength(1); expect(mergeDraft(hearPart({}, "why", line("Warm")), {}).why?.heard).toHaveLength(1); expect(typedPart(b, "objections", "Dear").objections).toEqual({ text: "Dear", by: "person", heard: [line("Rain")] });
    const both: Brief = { why: { text: "x", by: "person", suggested: said("y"), heard: [line("Warm")] } }; expect(settlePart(both, "why", true).why?.heard).toEqual([line("Warm")]);
  });
  it("used, it is added below the words that are there; ignored, it goes", () => {
    const b = hearPart(hearPart(old, "objections", line("Rain")), "objections", line("Zip"));
    expect(settleHeard(b, "objections", "Rain", true).objections).toEqual({ text: "Too dear\nRain", by: "person", heard: [line("Zip")] }); expect(settleHeard(b, "objections", "Rain", false).objections).toEqual({ text: "Too dear", by: "person", heard: [line("Zip")] });
    expect(settleHeard(hearPart({}, "why", line("Warm")), "why", "Warm", true)).toEqual({ why: { text: "Warm", by: "person" } }); expect(settleHeard(hearPart({}, "why", line("Warm")), "why", "Warm", false)).toEqual({}); expect(settleHeard(b, "objections", "Other", true)).toBe(b);
  });
});
it("the lines of one result go together, from every part, and nothing else changes", () => {
  const line = (text: string, work: string): Heard => ({ text, quote: `“${text}”`, work }), brief = hearPart(hearPart(hearPart(typedPart({}, "objections", "Dear"), "objections", line("Rain", "a")), "objections", line("Zip", "b")), "why", line("Warm", "a"));
  expect(dropHeard(brief, "a")).toEqual({ objections: { text: "Dear", by: "person", heard: [line("Zip", "b")] } }); expect(dropHeard(brief, "c")).toBe(brief);
});
