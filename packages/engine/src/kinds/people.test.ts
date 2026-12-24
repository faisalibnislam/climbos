// A person's work and media habits reach a reader only when the test's kind asks for them. Gender and income never do.
import { describe, expect, it } from "vitest";
import * as E from "../index.ts";

const hana: E.Persona = { ...E.personas[0]!, work: undefined, media: undefined };
const work: E.Work = { level: "director", industry: "software", companySize: "51-200", buys: "decides" };
const media: E.Media = { networks: ["linkedin", "x"], inbox: "overflowing", adBlocker: true };
const busy: E.Persona = { ...hana, work, media };
/** The lines `wants` adds to the plain text. */
const added = (text: string) => text.split("\n").filter((l) => !E.person(hana, "desktop").split("\n").includes(l));

describe("a person's work and media", () => {
  it("the kinds so far want neither", () => {
    expect(E.KINDS.website!.wants).toEqual([]);
    expect(E.KINDS.page!.wants).toEqual([]);
  });

  it("a cold email reader is told their work and inbox, never gender or income", () => {
    const p: E.Persona = { ...busy, gender: "Woman", income: "high", media: { ...media, inbox: "busy" } }, k = E.KINDS.coldEmail!;
    const text = E.person(p, "desktop", k.wants, k);
    expect(text).toContain("You work as");
    expect(text).toContain("Your inbox is busy");
    expect(text).not.toMatch(new RegExp(`\\b${p.gender}\\b`, "i"));
    expect(text).not.toMatch(/income|low|middle|high income/i);
  });

  it("a searcher is told how much they use social apps, never that they block ads, nor gender or income", () => {
    const p: E.Persona = { ...busy, gender: "Woman", income: "high" }, k = E.KINDS.searchAd!;
    const text = E.person(p, "desktop", k.wants, k);
    expect(text).toContain("- Media: You use social apps");
    expect(text).not.toMatch(/ad blocker|block ads/);
    expect(text).not.toContain("You work as a director");
    expect(text).not.toMatch(new RegExp(`\\b${p.gender}\\b`, "i"));
    expect(text).not.toMatch(/income/i);
  });

  it("someone in a feed or on a profile is told how much they use social apps, never which, nor gender or income", () => {
    for (const type of ["socialAd", "socialPost", "profile"] as const) {
      const k = E.KINDS[type]!, lines = [0, 1, 3, E.NETWORKS.length].map((n) => {
        const p: E.Persona = { ...busy, gender: "Woman", income: "high", media: { ...media, networks: E.NETWORKS.slice(0, n) } }, text = E.person(p, "phone", k.wants, k);
        expect(text).not.toMatch(/linkedin|instagram|facebook|tiktok|youtube|threads|income|\bwoman\b/i);
        expect(text).not.toMatch(/\bX\b|ad blocker|block ads|don't use social|You work as a director/);
        return text.split("\n").filter((l) => l.startsWith("- Media: "));
      });
      for (const l of lines) expect(l).toHaveLength(1);
      // How good someone is with apps says nothing about how often they open them.
      for (const techSkill of [10, 40, 60, 95]) expect(E.person({ ...busy, techSkill, media: { ...media, networks: [] } }, "phone", k.wants, k)).not.toMatch(/every day/);
      expect(lines.map((l) => l[0])).toEqual(["- Media: You seldom open social apps.", "- Media: You open a social app now and then.", "- Media: You use social apps most days.", "- Media: You are on social apps many times a day."]);
    }
  });

  it("nobody in the kinds of phase 6 is told their gender or income, and nobody at a shelf which networks they use", () => {
    const p: E.Persona = { ...busy, gender: "Woman", income: "high", media: { ...media, networks: [...E.NETWORKS] } };
    for (const type of ["sequence", "productEmail", "appListing", "youtube", "aiAnswer", "brandVoice", "support"] as const) {
      const text = E.person(p, "phone", E.KINDS[type]!.wants, E.KINDS[type]);
      expect(text).not.toMatch(/\bwoman\b|income/i);
      if (E.KINDS[type]!.scene === "shelf") expect(text).not.toMatch(/youtube|instagram|tiktok|facebook|linkedin/i);
    }
    expect(E.person(p, "phone", E.KINDS.support!.wants, E.KINDS.support)).not.toMatch(/- (?:Work|Media): /);
  });

  it("a document's reader is told their work, never gender or income", () => {
    const p: E.Persona = { ...busy, gender: "Woman", income: "high" };
    for (const type of ["deck", "proposal", "onePager", "pressRelease", "jobPost"] as const) {
      const text = E.person(p, "desktop", E.KINDS[type]!.wants, E.KINDS[type]);
      expect(text).toContain("You work as a director in software");
      expect(text).not.toMatch(/\bwoman\b/i);
      expect(text).not.toMatch(/income/i);
    }
  });

  it("are left out unless the kind wants them", () => {
    expect(E.person(busy, "desktop")).toBe(E.person(hana, "desktop"));
    expect(E.person(busy, "phone", [])).toBe(E.person(hana, "phone"));
  });

  it("a kind that wants work gets one Work line", () => {
    const text = E.person(busy, "desktop", ["work"]), lines = added(text);
    expect(text).toContain("You work as a director in software");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^- Work: /);
    expect(lines[0]).toContain("51 to 200 people");
    expect(lines[0]).toContain("You decide what your company buys.");
  });

  it("a kind that wants media gets one Media line", () => {
    const lines = added(E.person(busy, "desktop", ["media"]));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^- Media: /);
    expect(lines[0]).toContain("LinkedIn and X");
    expect(lines[0]).toMatch(/ad blocker/);
    expect(added(E.person(busy, "desktop", ["work", "media"]))).toHaveLength(2);
  });

  it("a person without them reads as before, even when the kind wants them", () => {
    expect(E.person(hana, "desktop", ["work", "media"])).toBe(E.person(hana, "desktop"));
  });

  it("every work and media line keeps gender and income out", () => {
    for (const level of E.WORK_LEVELS) for (const buys of E.BUYS) for (const inbox of E.INBOXES) {
      const p: E.Persona = { ...busy, gender: "Woman", income: "high", work: { ...work, level, buys }, media: { networks: [...E.NETWORKS], inbox, adBlocker: false } };
      for (const l of added(E.person(p, "phone", ["work", "media"]))) expect(l).not.toMatch(/\b(wom[ae]n|m[ae]n|male|female|gender|income|salary|wealthy|rich|poor|high|low)\b/i);
    }
  });
});

describe("Create visitors", () => {
  /** Answers with these people and remembers what it was asked. */
  const brain = (people: unknown[]) => {
    const asked: E.Request[] = [];
    return { asked, send: async (r: E.Request): Promise<E.Reply> => { asked.push(r); return { content: [{ type: "text", text: JSON.stringify({ people }) }], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model }; } };
  };
  const drafted = { name: "Ada Brandt", gender: "Woman", country: "Germany", language: "German", occupation: "head of sales", temperament: "Reads every line of a contract.", age: 44, english: "fluent", income: "high", device: "desktop", need: "none", look: E.LOOKS[0], ...Object.fromEntries(E.TRAITS.map((t) => [t.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`), 50])) };
  const fields = (r: E.Request) => Object.keys((((r.schema as E.Schema).properties as E.Schema).people as { items: { properties: object } }).items.properties);
  const signal = new AbortController().signal;

  it("fills work and media when the audience is about work", async () => {
    const b = brain([{ ...drafted, work_level: "director", industry: "industrial software", company_size: "201-1000", buys: "influences", networks: ["linkedin"], inbox: "busy", ad_blocker: false }]);
    const [p] = await new E.Analyst(b, "m", signal).people("Sales directors at software companies in Germany", 1, () => "id");
    expect(fields(b.asked[0]!)).toEqual(expect.arrayContaining(["work_level", "industry", "company_size", "buys", "networks", "inbox", "ad_blocker"]));
    expect(p!.work).toEqual({ level: "director", industry: "industrial software", companySize: "201-1000", buys: "influences" });
    expect(p!.media).toEqual({ networks: ["linkedin"], inbox: "busy", adBlocker: false });
  });

  it("leaves work out when Claude gives no industry, so the group still saves", async () => {
    const b = brain([{ ...drafted, work_level: "manager", industry: "   ", company_size: "11-50", buys: "uses", networks: ["x", "x"], inbox: "light", ad_blocker: true }]);
    const [p] = await new E.Analyst(b, "m", signal).people("Office managers at law firms", 1, () => "id");
    expect(p!.work).toBeUndefined();
    expect(p!.media).toEqual({ networks: ["x"], inbox: "light", adBlocker: true });
  });

  it("is never offered a screen reader, which a team sets on a person itself", async () => {
    const b = brain([drafted]);
    await new E.Analyst(b, "m", signal).people("Nurses in Spain", 1, () => "id");
    const people = ((b.asked[0]!.schema as E.Schema).properties as E.Schema).people as { items: { properties: Record<string, { enum: string[] }> } };
    expect(people.items.properties.need!.enum).toEqual(["none", "lowVision", "colorBlind", "dyslexia", "limitedMobility", "keyboardOnly"]);
  });

  it("asks nothing new when it isn't", async () => {
    const b = brain([drafted]);
    const [p] = await new E.Analyst(b, "m", signal).people("Nurses in Spain", 1, () => "id");
    expect(fields(b.asked[0]!)).not.toContain("work_level");
    expect(fields(b.asked[0]!)).not.toContain("networks");
    expect(p!.work).toBeUndefined();
    expect(p!.media).toBeUndefined();
  });

  it("tells work audiences apart", () => {
    for (const a of ["Small business owners in Ohio", "IT managers at hospitals", "B2B buyers of packaging", "Buyers at retail companies", "Founders of SaaS startups", "Restaurant owners in Lyon", "Procurement leads in retail companies"]) expect(E.aboutWork(a)).toBe(true);
    for (const a of ["Nurses in Spain", "Parents of toddlers", "Students who cook at home", "Retired gardeners", "Dog owners in Leeds", "Home buyers in Texas", "First-time car buyers"]) expect(E.aboutWork(a)).toBe(false);
  });
});
