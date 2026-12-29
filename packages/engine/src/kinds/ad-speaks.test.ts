// What a searcher is told, and when: nothing gives the ad away before the visit is over.
import { describe, expect, it } from "vitest";
import raw from "../../shared/examples.json" with { type: "json" };
import recorded from "./website-request.json" with { type: "json" };
import * as E from "../index.ts";
import { asBefore } from "../../test/since4.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (raw as any).run as E.Run, start = run.visits.find((v) => v.interview)!;
const ad: E.Subject = { type: "searchAd", title: "emergency plumber", files: [], fields: { business: "Larkfield Plumbing", headlines: "Fast repairs\nOpen now\nCall today" } };
const leave = { action: "leave", comment: "Not for me", count: 1, issue: "", leave_reason: "not_for_me", mood: "bored", target: "", text: "", x: 0, y: 0 };

/** Plays one visitor who does `acts` in turn, and returns every request. */
const played = async (setup: E.Setup, acts: object[], over: Partial<E.Browser> = {}) => {
  const asked: E.Request[] = [];
  const brain: E.Brain = { send: async (r) => {
    asked.push(structuredClone(r));
    const n = asked.length, act = acts[n - 1];
    return { content: [{ type: "tool_use", id: `t${n}`, name: act ? "act" : "interview", input: act ?? { ...start.interview, noticed: true } }] as unknown as E.Block[], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model };
  } };
  const browsers: E.Browsers = async (device) => ({
    device, crashed: false, open: async () => 1, picture: async () => ({ jpeg: new Uint8Array([1]), grey: new Uint8Array(1) }), state: async () => ({ url: "https://scene.climbos.invalid/", title: "emergency plumber", y: 0, height: 1, view: 1, textLength: 1 }),
    settle: async () => 0, takeEvents: () => ({ stopped: null, dialog: null, loadError: null }), press: async () => {}, close: async () => {}, ...over,
  }) as unknown as E.Browser;
  await E.playVisit({ ...start, situation: "Your sink is leaking", steps: [] }, { setup, brain, browsers, signal: new AbortController().signal, save: async () => {}, update: () => {} });
  return asked;
};
const words = (m: E.Message) => JSON.stringify(m.content);
const setupOf = (subject?: E.Subject): E.Setup => ({ ...run.setup, mode: "motivation", ownLanguage: false, condition: undefined, goal: undefined, subject });

describe("a searcher and the ad", () => {
  it("hears nothing of an ad under test until the visit is over, and is then asked about it by name", async () => {
    const asked = await played(setupOf(ad), [leave]);
    expect(asked).toHaveLength(2);
    expect(JSON.stringify([asked[0]!.messages, asked[0]!.tools])).not.toMatch(/\bads?\b|advert|Larkfield|Fast repairs/i);
    expect(JSON.stringify(asked[0]!.system)).not.toMatch(/advertis|Larkfield|Fast repairs|ad (?:is|being) tested/i);
    const last = words(asked[1]!.messages.at(-1)!);
    expect(last).toContain("You closed the results page. The visit is over.");
    expect(last).toContain("the ad from “Larkfield Plumbing”");
    expect(last).toContain("Not noticing it, skipping it and not clicking it are all normal.");
  });
  it("closes the results page when the page crashes", async () => {
    const crashed = await played(setupOf(ad), [{ ...leave, action: "escape", leave_reason: "not_leaving" }], { crashed: true });
    expect(words(crashed[1]!.messages.at(-1)!)).toContain("You closed the results page.");
  });
  it("every other kind ends as it always did", async () => {
    const end = async (subject?: E.Subject) => words((await played(setupOf(subject), [leave]))[1]!.messages.at(-1)!);
    for (const [type, noun] of [[undefined, "website"], ["page", "page"], ["newsletter", "inbox"], ["coldEmail", "inbox"]] as const)
      expect(await end(type && { type, title: "Hi", files: [], fields: {} })).toContain(JSON.stringify(E.over(`You closed the ${noun}.`)).slice(0, -1));
  });
  it("the marks of the other kinds hold, and an ad's covers its closing questions", () => {
    const mark = (type: E.Subject["type"]) => E.promptsMark({ ...run.setup, subject: { type, title: "Hi", files: [], fields: {} } });
    expect([E.promptsMark(), mark("page"), mark("newsletter"), mark("coldEmail")]).toEqual(["bfa472b64cb844fa", "b48ff97d34013529", "b1ba01842ec1fdfc", "7053e3b683490416"]);
    const k = E.KINDS.searchAd!, before = mark("searchAd"), closing = k.closing;
    try { k.closing = () => "Something else"; expect(mark("searchAd")).not.toBe(before); } finally { k.closing = closing; }
  });
});

const signal = new AbortController().signal, scene = "https://scene.climbos.invalid", searchAd = E.KINDS.searchAd!;
const fullAd: E.Subject = { ...ad, fields: { ...ad.fields, descriptions: "A plumber within the hour\nNo call-out fee", finalUrl: "https://larkfield.example/", sitelinks: "Prices\nAreas", seed: "s1" } };
/** The examples run as a search ad test. Its first searcher clicked the ad; the others never saw a results page. */
const searched = ((): E.Run => {
  const copy = structuredClone(run), first = copy.visits.find((v) => v.interview)!;
  first.steps = first.steps.map((s, i) => ({ ...s, url: `${scene}${i ? "/ad/own" : "/"}` }));
  return { ...copy, setup: { ...setupOf(fullAd), personas: copy.visits.map((v) => v.persona) } };
})();
/** The analyst's first request for a piece of work. The answer doesn't matter. */
const analyst = async (work: (a: E.Analyst) => Promise<unknown>) => {
  const asked: E.Request[] = [], brain: E.Brain = { send: async (r) => { asked.push(structuredClone(r)); throw new Error("recorded"); } };
  await work(new E.Analyst(brain, "m", signal)).catch(() => {});
  return asked[0]!;
};
const userText = (r: E.Request) => (r.messages[0]!.content as { text?: string }[]).map((b) => b.text ?? "").join("");

describe("the reasons to search", () => {
  it("ask why someone searches, never how they came across an ad", async () => {
    const r = await analyst((a) => a.situations(run.visits, run.site!, searchAd, fullAd)), system = String(r.system[0]!.text);
    expect(userText(r).endsWith(`\n\n${searchAd.arrives!(fullAd)}`)).toBe(true);
    expect(system).toContain("a reason in their own life to make this search, and a budget if money could matter.");
    expect(system).not.toMatch(/open this|came across|an ad,|by mistake/);
  });
  it("every other kind asks what it asked, with or without its subject", async () => {
    const plain = await analyst((a) => a.situations(run.visits, run.site!, E.KINDS.website!, fullAd));
    expect(asBefore(plain)).toEqual(recorded.situations);
    for (const type of ["page"] as const) {
      const kind = E.KINDS[type]!, before = await analyst((a) => a.situations(run.visits, run.site!, kind));
      expect(await analyst((a) => a.situations(run.visits, run.site!, kind, { ...ad, type }))).toEqual(before);
      expect(String(before.system[0]!.text)).toContain(`to open this ${kind.noun}, how they came across it (a search, a friend, an ad, a link), and a budget`);
    }
  });
  /** Plays a run whose analyst writes no reasons, and returns the request for them and what each visitor was given. */
  const reasons = async (subject: E.Subject | undefined, confirm = false) => {
    const asked: E.Request[] = [], brain: E.Brain = { send: async (r) => {
      if (r.job !== "situations") throw new Error("stop here");
      asked.push(structuredClone(r));
      return { content: [{ type: "text", text: JSON.stringify({ items: [] }) }] as unknown as E.Block[], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model };
    } };
    const personas = run.visits.slice(0, 3).map((v, i) => ({ ...v.persona, id: `second-${i}` }));
    const fresh: E.Run = { ...structuredClone(run), setup: { ...setupOf(subject), situations: undefined, ...(confirm ? { confirm: { personas } } : {}) }, analysis: undefined, ...(confirm ? {} : { site: undefined, visits: structuredClone(run.visits).map((v) => ({ ...v, situation: "" })) }) };
    const site = { name: "n", purpose: "p", audience: "a", features: [] };
    const prepared: string[] = [], answering: E.Brain = { send: async (r, s) => (r.job === "prepare" && prepared.push(String(r.system[0]!.text)), r.job === "prepare" ? { content: [{ type: "text", text: JSON.stringify(site) }] as unknown as E.Block[], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model } : brain.send(r, s)) };
    const done = await new E.RunEngine(fresh, {
      brain: answering, browsers: async () => { throw new Error("no browser"); },
      audit: async () => ({ audit: run.audit!, homeDesktop: new Uint8Array([1]), homePhone: new Uint8Array([2]) }),
      store: { run: async () => {}, visit: async () => {}, image: async () => {} },
    }).play();
    return { asked, prepared, given: (confirm ? done.confirm!.visits : done.visits).map((v) => v.situation) };
  };
  it("a run gives the analyst its ad, for both groups, and a searcher without a reason gets a plain one", async () => {
    for (const confirm of [false, true]) {
      const { asked, prepared, given } = await reasons(fullAd, confirm);
      if (!confirm) expect(prepared[0]).toContain("The ad under test is the ad from “Larkfield Plumbing”.");
      expect(asked).toHaveLength(1);
      expect(userText(asked[0]!).endsWith(searchAd.arrives!(fullAd))).toBe(true);
      expect(new Set(given)).toEqual(new Set(["You need an answer to this today."]));
    }
  });
  it("a website visitor without a reason gets the one they always got", async () => {
    for (const confirm of [false, true]) expect(new Set((await reasons(undefined, confirm)).given)).toEqual(new Set(["A link to this website caught your eye while you were online."]));
  });
});

describe("the analyst of a search ad", () => {
  const analyse = (r: E.Run) => analyst((a) => a.analyse(r, run.site!, run.audit!));
  it("places each finding in a part of the ad", async () => {
    const f = ((await analyse(searched)).schema as { properties: { findings: { items: { properties: Record<string, unknown>; required: string[] } } } }).properties.findings.items;
    expect(f.properties.part).toEqual({ type: "string", enum: ["headline", "description", "address", "sitelink"], description: "Which part of the ad it is about" });
    expect(f.required).toContain("part");
  });
  it("reads what each searcher was shown and did", async () => {
    const text = userText(await analyse(searched)), n = E.completed(searched).length, first = searched.visits.find((v) => v.interview)!;
    const shown = E.adShown(searched.setup, first.persona.id, first.device);
    expect(text).toContain(`  saw: headlines ${shown.headlines.map((h) => `“${h}”`).join(" | ")}; descriptions ${shown.descriptions.map((d) => `“${d}”`).join(" | ")}; links “Prices” | “Areas”; place ${shown.position} of 4\n  results page: clicked your ad at step 0\n`);
    // The step it names is the click itself, on the results page.
    expect(E.scenePath(first.steps[0]!.url)).toBe(E.SERP.list);
    expect(text.match(/\n  saw: headlines “/g)).toHaveLength(n);
    expect(text.match(/\n  results page: clicked nothing/g)).toHaveLength(n - 1);
  });
  it("is told what the study made and what is normal, for a search ad only", async () => {
    const rule = "- The study made the results page, the other ads and results, and the page each click ends on. Don't report problems with them. Every click ends there, so stopping or going back afterwards isn't a problem. Skipping an ad is normal. Findings are about the ad only.\n";
    expect(String((await analyse(searched)).system[0]!.text)).toContain(rule);
    for (const subject of [undefined, ...(["page"] as const).map((type) => ({ ...ad, type }))]) expect(String((await analyse({ ...run, setup: { ...run.setup, subject } })).system[0]!.text)).not.toContain("The study made");
  });
  it("describes only the ad under test, by its business or address", async () => {
    const profile = (kind: E.Kind, subject?: E.Subject) => analyst((a) => a.profile(run.audit!, new Uint8Array([1]), new Uint8Array([2]), kind, subject));
    const system = async (subject: E.Subject) => String((await profile(searchAd, subject)).system[0]!.text);
    expect(await system(fullAd)).toContain("The ad under test is the ad from “Larkfield Plumbing”. The other ads and results on the page aren't part of it, so leave them out.");
    expect(await system({ ...fullAd, fields: { ...fullAd.fields, business: "" } })).toContain("The ad under test is the ad from “larkfield.example”.");
    expect(JSON.parse(JSON.stringify(await profile(E.KINDS.website!, fullAd)))).toEqual(recorded.profile);
    for (const type of ["page", "newsletter", "coldEmail"] as const) expect(await profile(E.KINDS[type]!, { ...ad, type })).toEqual(await profile(E.KINDS[type]!));
  });
  it("a website's records say nothing of a results page", async () => {
    expect(userText(await analyse(run))).not.toMatch(/\n  (?:saw|results page):/);
  });
  it("says who didn't notice the ad, and tells the writer how to treat them", async () => {
    const copy = structuredClone(run);
    copy.setup = { ...copy.setup, subject: fullAd };
    copy.visits = copy.visits.map((v) => ({ ...v, steps: v.steps.map((s) => ({ ...s, url: `${scene}/` })) }));
    const people = E.completed(copy);
    people.forEach((v, i) => { v.interview!.noticed = i < 1; });
    const text = userText(await analyse(copy));
    expect(text.match(/results page: .*didn't notice the ad/g)).toHaveLength(people.length - 1);
    const told = (await analyse(copy)).system;
    expect(JSON.stringify(told)).toContain(`${people.length - 1} of ${people.length} searchers didn't notice the ad. Lead with that`);
    people.forEach((v) => { v.interview!.noticed = true; });
    const other = await analyse(copy);
    expect(userText(other)).not.toContain("didn't notice the ad\n");
    expect(JSON.stringify(other.system)).not.toContain("Lead with that");
    expect(JSON.stringify(other.system)).toContain("Never say how many real people would miss the ad.");
  });
  it("the two lines follow the reason they left, with only what happened", () => {
    const step = run.visits.find((x) => x.interview)!.steps[0]!, on = (...paths: string[]): E.Visit => ({ ...run.visits.find((x) => x.interview)!, steps: paths.map((p, index) => ({ ...step, index, url: `${scene}${p}` })) });
    const v = on("/ad/2", "/", "/ad/own", "/result/1", "/search"), shown: E.Shown = { headlines: ["A", "B", "C"], descriptions: ["D", "E"], sitelinks: ["F", "G"], position: 2 };
    const none: E.AdActs = { clicked: false, clickedAt: null, sitelink: false, competitors: 0, organic: 0, searchedAgain: false, first: null };
    const lines = (acts: Partial<E.AdActs>, s = shown, visit = v) => { const all = E.transcript(visit, undefined, undefined, { acts: { ...none, ...acts }, shown: s }).split("\n"), left = all.findIndex((l) => l.startsWith("  left: ")); return all.slice(left + 1, left + 3); };
    expect(lines({ clicked: true, clickedAt: 2, competitors: 1, organic: 1, searchedAgain: true, first: "own" })).toEqual(["  saw: headlines “A” | “B” | “C”; descriptions “D” | “E”; links “F” | “G”; place 2 of 4", "  results page: clicked your ad at step 1, clicked 1 competitor ad, clicked 1 other result, searched again"]);
    expect(lines({ competitors: 2, organic: 3, first: "competitor" })[1]).toBe("  results page: clicked 2 competitor ads, clicked 3 other results");
    expect(lines({})[1]).toBe("  results page: clicked nothing");
    expect(lines({}, { ...shown, descriptions: [], sitelinks: [] })[0]).toBe("  saw: headlines “A” | “B” | “C”; place 2 of 4");
    const clicked = (...paths: string[]) => { const x = on(...paths); return lines(E.adActs(x), shown, x)[1]; };
    expect(clicked("/", "/ad/own/site/2")).toBe("  results page: clicked your ad at step 0 through its link “G”");
    expect(clicked("/", "/ad/own", "/", "/ad/own/site/1")).toBe("  results page: clicked your ad at step 0, clicked its link “F” at step 2");
    expect(clicked("/", "/ad/own", "/")).toBe("  results page: clicked your ad at step 0");
    expect(clicked("/ad/own")).toBe("  results page: clicked your ad at step 0");
  });
  it("writes about people who use search engines", async () => {
    expect(JSON.stringify(await analyst((a) => a.people("Nurses in Spain", 3, () => "id", undefined, searchAd)))).toContain("how they use search engines");
  });
});

describe("the browser is told who it is for", () => {
  /** The arguments the browser factory was called with. */
  const opened = async (subject?: E.Subject) => {
    const calls: unknown[][] = [];
    await E.playVisit({ ...start, steps: [] }, { setup: setupOf(subject), brain: { send: async () => { throw new Error("stop here"); } }, signal, save: async () => {}, update: () => {},
      browsers: async (...args: unknown[]) => { calls.push(args); throw new Error("no browser"); } }).catch(() => {});
    return calls[0]!;
  };
  it("only for a kind whose readers each see their own version, or have its blanks filled in for them", async () => {
    const adArgs = await opened(fullAd);
    expect(adArgs).toHaveLength(5);
    expect(adArgs[4]).toEqual({ reader: start.persona.id });
    expect((await opened({ type: "newsletter", title: "Hi", files: [], fields: {} }))[4]).toEqual({ dark: E.prefersDark(start.persona), reader: start.persona.id });
    expect(await opened()).toHaveLength(4);
    expect((await opened({ type: "page", title: "Hi", files: [], fields: {} }))[4]).toEqual({ reader: start.persona.id });
  });
});

describe("the export of a search ad test", () => {
  it("says what simulated searchers can't tell, and nothing of sales", () => {
    const html = E.reportHtml(searched);
    expect(html).toContain(E.escapeHtml(searchAd.caveat!));
    expect(html).not.toContain("sign up or buy");
  });
});
