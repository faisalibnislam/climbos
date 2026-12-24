// Ads and social: what climbOS did itself must never count against the ad or post. From the audit of 2026-12-24; the codes are its rows.
import { describe, expect, it } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as E from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const base = (raw as Any).run as E.Run, one = E.completed(base)[0]!, host = "https://scene.climbos.invalid";
const file = (name: string, mime = "image/png"): E.SubjectFile => ({ name, mime, size: 10, asset: name });
const subject = (type: E.Subject["type"], over: Partial<E.Subject> = {}): E.Subject => ({ type, title: "Larkfield", text: "Fresh words", files: [file("a.png")], fields: {}, ...over });
const visit = (paths: string[], n = 0, over: Partial<E.Visit> = {}): E.Visit => ({ ...one, id: `V${String(n + 1).padStart(2, "0")}`, persona: { ...E.personas[n]!, need: "none" }, steps: paths.map((p, index) => ({ ...one.steps[0]!, index, url: host + p, stoppedAt: undefined, nothingHappened: false, act: { ...one.steps[0]!.act, action: "click" as const } })), interview: { ...one.interview!, noticed: true }, ...over });
/** A run made by this engine, or with `engine` by another one. Before 3 nothing says which. */
const run = (s: E.Subject, visits: E.Visit[], engine: number | null = 4): E.Run => { const { engine: _, ...rest } = base; return { ...rest, ...(engine ? { engine: { version: engine, prompts: "", models: {} } } : {}), setup: { ...base.setup, url: `${host}/`, subject: s, personas: visits.map((v) => v.persona) }, visits } as E.Run; };
const seen = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
/** What the report's writer is sent. */
async function told(r: E.Run): Promise<string> {
  const asked: E.Request[] = [], brain: E.Brain = { send: async (q) => { asked.push(q); throw new Error("recorded"); } };
  await new E.Analyst(brain, "m", new AbortController().signal).analyse(r, base.site!, { pages: [], checks: [] }).catch(() => {});
  return JSON.stringify(asked[0]);
}
const TEN = Array.from({ length: 10 }, (_, i) => i);

describe("a banner nobody scrolled to (A3)", () => {
  const banner = subject("banner", { fields: { sizes: "300x250" } }), low = { onScreen: false, interview: { ...one.interview!, noticed: false } };
  const r = run(banner, [visit(["/"], 0, low), visit(["/"], 1, low), visit(["/"], 2, low), visit(["/", "/ad/own/1"], 3, { onScreen: true })]);
  it("the kind says what to look for on the screen", () => expect(E.KINDS.banner!.own).toBe("a.own"));
  it("wasn't reached, which isn't the same as not noticed", () => {
    expect(E.leftBefore(r)).toBe(3);
    expect(E.unnoticed(r)!.headline).toBe("3 of 4 readers left before reaching your ad.");
    expect(E.didLine(r.setup, r.visits[0]!)).toBe("  on the article: left before the banner was on their screen");
    expect(E.didLine(r.setup, r.visits[3]!)).toBe("  on the article: clicked the 300x250 banner");
    expect(seen(E.reportHtml(r))).toContain("3 of 4 readers left before reaching it.");
  });
  it("nobody could see a banner that was never on their screen, and a comparison leaves them out", () => {
    expect(E.bannerSummary(r)!.sizes[0]).toMatchObject({ clicked: 1, shown: 1 });
    expect(E.bannerVersus([r, { ...r, visits: r.visits.map((v) => ({ ...v, onScreen: true })) }])).toEqual({ clicked: [1, 1], people: 1, gone: 3 });
  });
  it("an older report, where nobody looked, reads as it did", () => {
    const old = run(banner, TEN.slice(0, 4).map((n) => visit(["/"], n)), null);
    expect(E.leftBefore(old)).toBeNull();
    expect(E.bannerSummary(old)!.sizes[0]!.shown).toBe(4);
  });
});

describe("people who click a link under the ad (A4)", () => {
  const ad = subject("searchAd", { title: "emergency plumber", files: [], text: undefined, fields: { headlines: "One\nTwo\nThree", descriptions: "A\nB", sitelinks: "Prices\nAreas", finalUrl: "https://larkfield.example/", seed: "one" } });
  const visits = [visit(["/", "/ad/own/site/2"], 0), visit(["/", "/ad/own"], 1), visit(["/", "/ad/own/site/1", "/", "/ad/own"], 2), visit(["/"], 3)], r = run(ad, visits), page: E.Setup = { ...base.setup, subject: undefined };
  it("don't go on to a page that isn't the one they chose", () => {
    const next = E.landingSetup(page, r);
    expect(next.personas.map((p) => p.id)).toEqual([visits[1]!.persona.id, visits[2]!.persona.id]);
    for (const s of Object.values(next.situations!)) expect(s).toContain("into a search engine and clicked this ad: “");
  });
  const side = (who: E.Visit[]): E.Run => ({ ...run(ad, who), setup: { ...page, personas: who.map((v) => v.persona) }, visits: who.map((v, i) => ({ ...v, id: `V0${i + 1}`, steps: [{ ...one.steps[0]!, url: page.url }] })) });
  it("the report says how many, and why", () => {
    const j = E.journey(r, side([visits[1]!, visits[2]!]))!;
    expect(j).toMatchObject({ clicked: 3, arrived: 2, aside: 1 });
    expect(E.missingNote(j)).toBeNull();
    expect(E.asideNote(j)).toBe("1 of the 3 people who clicked chose a link under the ad. That link has a page of its own, which this test doesn’t have, so they didn’t go on.");
    expect(seen(E.journeyFigures(r, side([visits[1]!, visits[2]!])))).toContain(E.asideNote(j)!);
    expect(seen(E.journeyFigures(r, side([visits[1]!, visits[2]!])))).toContain("Chose a link under the ad");
  });
  it("when nobody chose the ad itself, it doesn't say that nobody clicked", () => {
    const only = seen(E.journeyFigures(run(ad, [visits[0]!, visits[3]!]), null));
    expect(only).toContain("The only person who clicked chose a link under the ad.");
    expect(only).not.toMatch(/Nobody clicked|Nobody has finished/);
  });
  it("an older pair, where they did go on, reads as it did", () => {
    const old = { ...r, engine: undefined }, j = E.journey(old, { ...side(visits.slice(0, 3)), engine: undefined })!;
    expect(j).toMatchObject({ clicked: 3, arrived: 3, aside: 0 });
    expect(E.asideNote(j)).toBeNull();
    // One who didn't finish then is said as it was.
    const half = side(visits.slice(0, 3));
    expect(E.missingNote(E.journey(old, { ...half, engine: undefined, visits: half.visits.map((v, i) => (i ? v : { ...v, status: { stopped: {} }, interview: undefined })) })!)).toBe("1 of the 3 people who clicked didn’t finish the visit to the page.");
  });
});

describe("nobody clicked (A6)", () => {
  const plain = "With 10 people, no clicks is normal even for a good ad. Read their reasons for passing.";
  const ad = subject("searchAd", { title: "plumber", files: [], text: undefined, fields: { headlines: "One\nTwo\nThree", descriptions: "A\nB", seed: "one" } });
  it("says how many there were, that it is normal, and what to read", () => {
    const r = run(ad, TEN.map((n) => visit(["/"], n)));
    expect(E.noClicks(r)).toBe(plain);
    expect(seen(E.journeyFigures(r, null))).toContain(`Nobody clicked the ad, so nobody reached the page. ${plain}`);
    expect(E.noClicks(run(ad, [visit(["/"])]))).toBe("With 1 person, no clicks is normal even for a good ad. Read their reason for passing.");
    expect(E.noClicks(null)).toBe("With so few people, no clicks is normal even for a good ad. Read their reasons for passing.");
  });
  it("and so for a post in a feed and a page nobody signed up on", () => {
    const feed = run(subject("socialAd"), TEN.map((n) => visit(["/"], n, { onScreen: true })));
    expect(E.nobodyMeans(feed)).toBe("With 10 people, that is normal even for a good ad. Read their reasons for passing.");
    expect(seen(E.socialFigures(feed))).toContain("Nobody tapped, liked or opened it. With 10 people, that is normal even for a good ad.");
    expect(E.nobodyMeans({ ...feed, setup: { ...feed.setup, subject: subject("socialPost") } })).toContain("even for a good post.");
    // When nobody ever reached it there are no reasons for passing.
    expect(E.nobodyMeans({ ...feed, visits: feed.visits.map((v) => ({ ...v, onScreen: false })) })).toBeNull();
    expect(E.noSignups(feed, 3)).toBe("With 3 people on the page, no sign-ups is normal even for a good page. Read why they left.");
  });
  it("an older report keeps its sentence", () => {
    const old = run(ad, TEN.map((n) => visit(["/"], n)), 3);
    expect(E.noClicks(old)).toBe("That is the finding: the ad didn’t earn a click from these people.");
    expect(E.nobodyMeans(run(subject("socialAd"), [visit(["/"], 0, { onScreen: true })], 3))).toBe("That is the finding.");
    expect(E.noSignups(old, 3)).toBe("That is the finding: the page didn’t turn a click into a sign-up for these people.");
  });
});

describe("the only real picture (A10)", () => {
  const says = "Yours was the only real picture or video in this feed", photo = (s: E.Subject, engine?: number | null) => E.feedNotes(run(s, [visit(["/"], 0, { onScreen: true })], engine)).join(" ");
  it("isn't said when the other posts have photographs too", () => {
    for (const s of [subject("socialAd", { fields: { feed: "photo" } }), subject("socialPost", { files: [file("v.mp4", "video/mp4")], fields: { feed: "video" } })]) expect(photo(s)).not.toContain(says);
  });
  it("an older report still says it", () => expect(photo(subject("socialAd", { fields: { feed: "photo" } }), 3)).toContain(says));
});

describe("a video nobody could play (A12)", () => {
  const film = file("v.mp4", "video/mp4"), line = "The video was shown as still pictures with its captions, and nobody could play it.";
  it("the writer is told, in a feed and on a shelf", async () => {
    for (const s of [subject("socialAd", { files: [film], fields: { feed: "video" } }), subject("socialPost", { files: [film] }), subject("youtube", { files: [file("t.png"), film] })]) {
      expect(E.kindOf({ ...base.setup, subject: s }).made!(s)).toContain(line);
      expect(await told(run(s, [visit(["/"], 0, { onScreen: true })]))).toContain(line);
    }
  });
  it("and not when there is no video", () => {
    for (const s of [subject("socialAd"), subject("youtube")]) expect(E.kindOf({ ...base.setup, subject: s }).made?.(s) ?? "").not.toContain("play it");
  });
});

describe("clicks on one headline (A14)", () => {
  const ad = subject("searchAd", { title: "plumber", files: [], text: undefined, fields: { headlines: "One\nTwo\nThree", descriptions: "A\nB", seed: "one" } });
  const of = (n: number, engine?: number) => run(ad, TEN.slice(0, n).map((i) => visit(["/", ...(i ? [] : ["/ad/own"])], i, { device: "desktop" })), engine);
  it("count from 8 viewers on, and before that only who saw it does", () => {
    expect([E.enoughSaw(of(7)), E.enoughSaw(of(7, 3))]).toEqual([8, 3]);
    const few = seen(E.adFigures(of(7))), many = seen(E.adFigures(of(8)));
    expect(few).toContain("One 7 saw it");
    expect(few).not.toMatch(/One [\d ]*1 of 7/);
    expect(many).toMatch(/One\s+1 of 8/);
  });
  it("an older report shows the counts it had", () => expect(seen(E.adFigures(of(7, 3)))).toMatch(/One\s+1 of 7/));
});

describe("someone who blocks ads (A16)", () => {
  const blocks: E.Persona = { ...E.personas[0]!, media: { networks: ["linkedin"], inbox: "busy", adBlocker: true } };
  it("isn't told so in any test of an ad, since they are shown one", () => {
    for (const type of ["searchAd", "socialAd", "banner"] as const) { const k = E.KINDS[type]!; expect([type, E.person(blocks, "desktop", k.wants, k)]).toEqual([type, expect.not.stringMatching(/ad blocker|block ads/)]); }
  });
  it("and the report doesn't count them apart, as an older one did", () => {
    const ad = subject("searchAd", { title: "plumber", files: [], fields: { headlines: "One\nTwo\nThree", descriptions: "A\nB" } }), of = (engine: number) => run(ad, [visit(["/"], 0, { persona: blocks }), visit(["/"], 1)], engine);
    expect(E.adNotes(of(4)).blockers).toBeNull();
    expect(E.adNotes(of(3)).blockers).toContain("On a real results page they may never see yours.");
  });
});

describe("a picture shown whole (A23)", () => {
  const shape = (feed: string, size: string) => E.socialChecks(subject("socialPost", { fields: { feed, sizes: size } })).find((c) => c.id === "pictureShape")!.result;
  it("is one the feed doesn't crop, by the same table", () => {
    for (const feed of E.FEED_STYLES) for (const size of [[1080, 1080], [1080, 1350], [1080, 1440], [1080, 1920], [1200, 628], [1920, 1080], [2400, 1000]] as [number, number][])
      expect([feed, size, shape(feed, size.join("x"))]).toEqual([feed, size, E.shownWhole(feed, size) ? "pass" : "warning"]);
  });
});

describe("the networks' limits (A24)", () => {
  const tags = (feed: string, n: number) => E.socialChecks(subject("socialPost", { text: `Fresh ${Array.from({ length: n }, (_, i) => `#tag${"abcdefghijklmnopqrstuvwxyzabcdefghij"[i]}x`).join(" ")}`, fields: { feed } })).find((c) => c.id === "hashtags")!;
  it("a photo post with more than 5 hashtags may be refused", () => {
    expect(tags("photo", 5).result).toBe("pass");
    expect(tags("photo", 6)).toMatchObject({ result: "warning", detail: "6 hashtags. Photo apps now often take 5 at most, so it may be refused or lose the rest." });
    expect(tags("photo", 31).result).toBe("fail");
  });
  it("an ad can have eight links, of which a computer shows six", () => {
    const ad = subject("searchAd", { title: "x", files: [], fields: { headlines: "A\nB\nC", descriptions: "A\nB", sitelinks: "1a\n2a\n3a\n4a\n5a\n6a\n7a\n8a" } }), r = run(ad, [visit(["/"])]);
    expect(E.AD_LIMITS.sitelinks).toBe(8);
    expect(E.adShown(r.setup, r.visits[0]!.persona.id, "desktop").sitelinks).toHaveLength(6);
    expect(E.adShown(r.setup, r.visits[0]!.persona.id, "phone").sitelinks).toHaveLength(4);
  });
});
