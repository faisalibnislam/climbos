// What the analyst is asked and told about the five types met in a scene.
import { describe, expect, it } from "vitest";
import raw from "../../shared/examples.json" with { type: "json" };
import * as E from "../index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (raw as any).run as E.Run, scene = "https://scene.climbos.invalid", signal = new AbortController().signal;
const subject = (type: E.Subject["type"], over: Partial<E.Subject> = {}): E.Subject => ({ type, title: "Larkfield", text: "Fresh words", files: [{ name: "a.png", mime: "image/png", size: 1, asset: "a" }], fields: { name: "Larkfield Plumbing", finalUrl: "https://larkfield.example/", sizes: "300x250" }, ...over });
/** The analyst's first request for a piece of work. The answer doesn't matter. */
const analyst = async (work: (a: E.Analyst) => Promise<unknown>) => {
  const asked: E.Request[] = [], brain: E.Brain = { send: async (r) => { asked.push(structuredClone(r)); throw new Error("recorded"); } };
  await work(new E.Analyst(brain, "m", signal)).catch(() => {});
  return asked[0]!;
};
const userText = (r: E.Request) => (r.messages[0]!.content as { text?: string }[]).map((b) => b.text ?? "").join("");
const system = (r: E.Request) => String(r.system[0]!.text);
/** The examples run as another kind of test. Its first person stood on `paths`; everyone else never left the first page. */
const as = (s: E.Subject | undefined, ...paths: string[]): E.Run => {
  const copy = structuredClone(run), first = copy.visits.find((v) => v.interview)!;
  copy.visits = copy.visits.map((v) => ({ ...v, steps: v.id === first.id ? paths.map((p, index) => ({ ...v.steps[0]!, index, stoppedAt: undefined, url: scene + p })) : v.steps.map((x) => ({ ...x, stoppedAt: undefined, url: `${scene}/` })) }));
  return { ...copy, setup: { ...copy.setup, subject: s } };
};
const analyse = (r: E.Run) => analyst((a) => a.analyse(r, run.site!, run.audit!));
const part = async (r: E.Run) => ((await analyse(r)).schema as unknown as { properties: { findings: { items: { properties: Record<string, unknown> } } } }).properties.findings.items.properties.part;

describe("the reasons to be there", () => {
  it.each([["socialAd", "to be scrolling right now"], ["socialPost", "to be scrolling right now"], ["banner", "to be reading the news right now"]] as const)("a %s asks for a moment in someone's day", async (type, reason) => {
    const kind = E.KINDS[type]!, s = subject(type), r = await analyst((a) => a.situations(run.visits, run.site!, kind, s));
    expect(userText(r).endsWith(`\n\n${kind.arrives!(s)}`)).toBe(true);
    expect(system(r)).toContain(`a reason in their own life ${reason}, and a budget`);
    expect(system(r)).not.toMatch(/search|came across/);
  });
  it("a profile and a prototype ask why someone looks it up or tries it, never of an ad they saw", async () => {
    for (const type of ["profile", "prototype"] as const) {
      const r = await analyst((a) => a.situations(run.visits, run.site!, E.KINDS[type]!, subject(type)));
      expect(system(r)).toContain(`a reason in their own life ${E.KINDS[type]!.reason}, and a budget`);
      // Someone who tries a design has a reason to. Until engine 4 one or two were told they had none, and counted.
      expect(system(r)).not.toContain("not interested in it at all");
      expect(system(r)).not.toMatch(/make this search|came across|\bads?\b|a link/);
    }
  });
  it("someone without a written reason gets a plain one", () => {
    expect((["socialAd", "socialPost", "banner", "profile", "prototype", "searchAd"] as const).map((t) => E.usualReason(E.KINDS[t]!))).toEqual(["You have a few minutes to yourself.", "You have a few minutes to yourself.", "You are catching up on the news.", "Someone you know mentioned this account.", "You said you would try out a new design.", "You need an answer to this today."]);
  });
  it("people are written by their habits there", async () => {
    for (const [type, uses] of [["socialAd", "scroll social feeds"], ["banner", "read articles online"], ["profile", "look up profiles"], ["prototype", "try out designs"]] as const)
      expect(JSON.stringify(await analyst((a) => a.people("Nurses in Spain", 3, () => "id", undefined, E.KINDS[type]!)))).toContain(`how they ${uses}`);
  });
});

describe("the analyst of the five", () => {
  it("places each finding in a part", async () => {
    expect(await part(as(subject("socialAd"), "/"))).toEqual({ type: "string", enum: ["creative", "text", "headline", "button"], description: "Which part of the post it is about" });
    expect(await part(as(subject("socialPost"), "/"))).toMatchObject({ enum: ["creative", "text"], description: "Which part of the post it is about" });
    expect(await part(as(subject("profile"), "/"))).toMatchObject({ enum: ["bio", "posts", "address"], description: "Which part of the profile it is about" });
    expect(await part(as(subject("banner"), "/"))).toBeUndefined();
  });
  it("reads what each person did, after why they left", async () => {
    const text = userText(await analyse(as(subject("socialAd"), "/", "/", "/own/like")));
    expect(text).toMatch(/\n  left: [^\n]+\n  in the feed: first tapped it at step 1, liked it\n/);
    expect(text.match(/\n  in the feed: did nothing with it/g)).toHaveLength(E.completed(run).length - 1);
    expect(userText(await analyse(as(subject("banner"), "/", "/ad/own/1")))).toContain("  on the article: clicked the 300x250 banner\n");
    for (const s of [undefined, subject("page"), subject("newsletter"), subject("searchAd")]) expect(userText(await analyse(as(s, "/", "/own/like")))).not.toMatch(/in the feed:|on the article:|on the profile:|in the prototype:/);
  });
  it("is told which parts climbOS made, and to forecast nothing", async () => {
    const told = async (s: E.Subject) => system(await analyse(as(s, "/")));
    for (const [type, it] of [["socialAd", "ad"], ["socialPost", "post"]] as const) {
      const t = await told(subject(type));
      expect(t).toContain("The study made the feed, the other posts in it, and the pages a tap ends on. Don't report problems with them.");
      expect(t).toContain(`Findings are about the ${it} only.`);
      expect(t).toContain(`Someone who didn't notice the ${it} can't judge it.`);
    }
    expect(await told(subject("banner"))).toContain("The study made the article, the other ads on it, and the page each click ends on. Don't report problems with them.");
    expect(await told(subject("profile"))).toContain("The study made the page around the profile and the pages its buttons end on.");
    expect(await told(subject("prototype"))).toContain("A click anywhere on a screen goes to the next one.");
    expect(await told(subject("prototype", { files: [], link: "https://x.example/p" }))).not.toContain("The study");
    expect(await told(subject("prototype", { files: [], link: "https://x.example/p" }))).toContain("The tool's own bar, buttons, messages and offers to sign in, and the time it takes to load, aren't part of the design.");
    expect(await told(subject("prototype", { files: [], link: "https://x.example/p" }))).toContain("is stopped by the study, on the design's own screens too, so nobody gets past such a screen. That is the study's doing");
    expect(await told(subject("prototype"))).not.toContain("design tool");
    for (const type of ["socialAd", "socialPost", "banner", "profile"] as const) expect(await told(subject(type))).toContain("Never forecast reach, views, clicks, likes, comments, shares or followers.");
  });
  it("marks who didn't notice it, and leads with that when most didn't", async () => {
    const r = as(subject("socialPost"), "/", "/own/like"), n = E.completed(r).length;
    for (const v of E.completed(r)) v.interview!.noticed = false;
    const asked = await analyse(r);
    expect(userText(asked).match(/in the feed: did nothing with it, didn't notice the post\n/g)).toHaveLength(n - 1);
    expect(userText(asked)).toContain("in the feed: first tapped it at step 0, liked it\n");
    expect(system(asked)).toContain(`${n - 1} of ${n} viewers didn't notice the post. Lead with that and don't call the post unclear.`);
  });
  it("tells who left before reaching it apart from who missed it", async () => {
    const r = as(subject("socialPost"), "/"), n = E.completed(r).length;
    for (const v of E.completed(r)) { v.interview!.noticed = false; v.onScreen = false; }
    const asked = await analyse(r);
    expect(userText(asked).match(/in the feed: left before the post was on their screen\n/g)).toHaveLength(n);
    expect(userText(asked)).not.toContain("didn't notice the post");
    expect(system(asked)).toContain(`${n} of ${n} viewers left before the post was on their screen. Lead with that`);
  });
  it("describes only what is under test", async () => {
    const told = async (s: E.Subject) => system(await analyst((a) => a.profile(run.audit!, new Uint8Array([1]), new Uint8Array([2]), E.KINDS[s.type]!, s)));
    expect(await told(subject("socialAd"))).toContain("The ad under test is the ad from “Larkfield Plumbing”. The other posts in the feed aren't part of it, so leave them out.");
    expect(await told(subject("socialPost"))).toContain("The post under test is the post from “Larkfield Plumbing”.");
    expect(await told(subject("banner"))).toContain("The ad under test is the ad from “larkfield.example”. The article and the other ads aren't part of it, so leave them out.");
    expect(await told(subject("profile"))).not.toContain("under test");
  });
});

describe("the export", () => {
  it("says what simulated viewers can't tell", () => {
    const html = E.reportHtml(as(subject("socialAd"), "/", "/own/like"));
    expect(html).toContain(E.escapeHtml(E.KINDS.socialAd!.caveat!));
  });
});

describe("whether a post was ever on someone's screen", () => {
  const leave = { action: "leave", comment: "Enough", count: 1, issue: "", leave_reason: "satisfied", mood: "bored", target: "", text: "", x: 0, y: 0 }, down = { ...leave, action: "scroll_down", leave_reason: "not_leaving" };
  /** Plays one viewer who does `acts`. `seen` is what the screen answers each time it is asked. */
  const played = async (s: E.Subject | undefined, acts: object[], seen?: boolean[]) => {
    const looked: string[] = [], one = run.visits.find((v) => v.interview)!;
    let n = 0;
    const brain: E.Brain = { send: async (r) => { const act = acts[n++]; return { content: [{ type: "tool_use", id: `t${n}`, name: act ? "act" : "interview", input: act ?? { ...one.interview, noticed: true } }] as unknown as E.Block[], stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model }; } };
    const browsers: E.Browsers = async (device) => ({
      device, crashed: false, open: async () => 1, picture: async () => ({ jpeg: new Uint8Array([1]), grey: new Uint8Array(1) }), state: async () => ({ url: `${scene}/`, title: "Feed", y: 0, height: 1, view: 1, textLength: 1 }), scroll: async () => {},
      settle: async () => 0, takeEvents: () => ({ stopped: null, dialog: null, loadError: null }), close: async () => {}, ...(seen ? { sees: async (part: string) => { looked.push(part); return seen.shift()!; } } : {}),
    }) as unknown as E.Browser;
    const v = await E.playVisit({ ...one, steps: [] }, { setup: { ...run.setup, ownLanguage: false, condition: undefined, goal: undefined, subject: s }, brain, browsers, signal, save: async () => {}, update: () => {} });
    return { at: v.onScreen, looked };
  };
  it("is looked at on every screen until it was there, in a feed and an article only", async () => {
    expect(await played(subject("socialAd"), [down, down, leave], [false, true])).toEqual({ at: true, looked: [E.OWN_POST, E.OWN_POST] });
    expect((await played(subject("socialPost"), [down, leave], [false, false])).at).toBe(false);
    expect((await played(subject("socialPost"), [leave])).at).toBeUndefined();
    expect(await played(subject("banner"), [down, leave], [false, true])).toEqual({ at: true, looked: [E.OWN_BANNER, E.OWN_BANNER] });
    for (const s of [undefined, subject("profile"), subject("searchAd")]) expect(await played(s, [leave], [true])).toEqual({ at: undefined, looked: [] });
  });
});
