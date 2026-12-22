// What people did in the feed, on the article, on the profile and through the screens, counted from the pages they stood on.
import { describe, expect, it, test } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import { bannerActs, bannersShown, bannerSummary, chatSummary, clean, completed, didLine, escapeHtml, executive, feedActs, feedSummary, feedVersus, feedVersusFigures, groupRows, judged, KINDS, kindOf, leftBefore, method, missingScreen, noGrade, noticedAd, overview, profileActs, profileSummary, reportHtml, reportWords, scorecard, screenActs, screensMissing, screensSummary, signals, slidesHtml, socialFigures, socialPart, unnoticed, type Act, type Persona, type Run, type Subject, type SubjectFile, type Visit } from "./index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const base = (raw as any).run as Run, one = completed(base)[0]!, host = "https://scene.climbos.invalid";
const names = ["Ana Reyes", "Ben Okoro", "Cleo Hart", "Dev Rao", "Eli Stone", "Fay Lund", "Gus Pell", "Hana Ito", "Ivo Kral", "Jo Marsh"];
const people: Persona[] = names.map((name, i) => ({ ...one.persona, id: `p${i}`, name, age: i % 2 ? 65 : 22 }));
type At = string | { path: string; type?: string; stopped?: string; dead?: boolean };
/** Someone who stood on these pages, one step each. A plain path is a click; `type` is what they typed there. */
const visit = (paths: At[], who = people[0]!, noticed = true): Visit => ({
  ...one, id: `V${who.id}`, persona: who, interview: { ...one.interview!, noticed },
  steps: paths.map((p, index) => {
    const at = typeof p === "string" ? { path: p } : p;
    const act: Act = { ...one.steps[0]!.act, action: at.type === undefined ? "click" : "type", text: at.type ?? "" };
    return { ...one.steps[0]!, index, act, url: host + at.path, stoppedAt: at.stopped, nothingHappened: at.dead ?? false };
  }),
});
const file = (name: string, mime = "image/png"): SubjectFile => ({ name, mime, size: 10, asset: name });
const subject = (type: Subject["type"], over: Partial<Subject> = {}): Subject => ({ type, title: "Larkfield", text: "Fresh words", files: [file("a.png")], fields: {}, ...over });
const run = (s: Subject | undefined, visits: Visit[]): Run => ({ ...base, setup: { ...base.setup, subject: s, personas: visits.map((v) => v.persona) }, visits });
/** One person for each list of pages. */
const group = (s: Subject | undefined, ...all: At[][]) => run(s, all.map((p, i) => visit(p, people[i])));
const failed = (v: Visit): Visit => ({ ...v, status: { failed: { _0: "x" } }, interview: undefined });
const ad = subject("socialAd"), post = subject("socialPost");

describe("a visit to the feed", () => {
  const acts = (...p: At[]) => feedActs(visit(p));
  it("reads each act from the page it leads to", () => {
    expect(acts("/", "/")).toEqual({ stopped: false, stoppedAt: null, more: false, watched: false, sound: false, slides: 0, liked: false, commented: false, comment: null, shared: false, hid: false, profile: false, clicked: false, others: 0 });
    expect(acts("/", "/own/more")).toMatchObject({ more: true, stopped: true, stoppedAt: 1 });
    expect(acts("/own/watch/sound")).toMatchObject({ watched: true, sound: true });
    expect(acts("/own/watch")).toMatchObject({ watched: true, sound: false });
    expect(acts("/own/like")).toMatchObject({ liked: true, clicked: false });
    expect(acts("/own/share/")).toMatchObject({ shared: true, stopped: true });
    expect(acts("/own/profile")).toMatchObject({ profile: true, stopped: true });
    expect(acts("/ad/own?x=1#a")).toMatchObject({ clicked: true, stopped: true });
    expect(acts("/", "/own/slide/2", "/own/slide/3", "/own/slide/2")).toMatchObject({ slides: 2, stopped: true, stoppedAt: 1 });
    expect(acts("/post/1", "/post/2", "/post/1")).toMatchObject({ others: 2, stopped: false });
    // Whatever is done to a made-up post is that post once, and never the tested one.
    expect(acts("/post/1", "/post/1/like", { path: "/post/1/comment", type: "hi", stopped: "Post" }, "/post/1/comment/sent", "/post/3/sound", "/post/x/like", "/post/40x")).toMatchObject({ others: 2, stopped: false, liked: false, commented: false, comment: null, sound: false });
  });
  it("hiding it alone isn't stopping on it", () => {
    expect(acts("/own/hide")).toMatchObject({ hid: true, stopped: false, stoppedAt: null });
  });
  it("a comment counts once it was posted, and keeps the words as typed", () => {
    expect(acts({ path: "/own/comment", type: " <b>nice</b> " }, { path: "/own/comment", stopped: "Post" })).toMatchObject({ commented: true, comment: "<b>nice</b>", stopped: true, stoppedAt: 0 });
    expect(acts({ path: "/own/comment", type: "hi" }, "/own/comment/sent")).toMatchObject({ commented: true, comment: "hi" });
    expect(acts("/", { path: "/own/comment", type: "hi" })).toMatchObject({ commented: false, stopped: true, stoppedAt: 1 });
    expect(acts({ path: "/own/comment", type: "first" }, { path: "/own/comment", type: "  " }).comment).toBe("first");
    expect(acts({ path: "/own/comment", type: "a\u0000b\nc" }).comment).toBe("ab c");
    expect([...new Intl.Segmenter("en").segment(acts({ path: "/own/comment", type: "👍🏽".repeat(400) }).comment!)]).toHaveLength(280);
  });
});

describe("a run in the feed", () => {
  it("counts finished people only", () => {
    const r = group(ad, ["/", "/own/like"], ["/", "/own/share", "/own/like"], ["/", "/ad/own"], ["/", "/own/hide"], ["/"]);
    r.visits.push(failed(visit(["/own/like"], people[5])));
    expect(feedSummary(r)).toEqual({ viewers: 5, stopped: 3, more: 0, watched: 0, sound: 0, liked: 2, commented: 0, shared: 1, engaged: 2, clicked: 1, hid: 1, video: false, comments: [] });
    expect(feedSummary(group(subject("socialPost", { files: [file("a.mp4", "video/mp4")] }), ["/"]))!.video).toBe(true);
    for (const s of [undefined, subject("page"), subject("searchAd"), subject("banner"), subject("profile")]) expect(feedSummary(group(s, ["/"]))).toBeNull();
  });
  it("nobody stopping is a finding, not an error", () => {
    const r = group(ad, ["/"], ["/", "/"], ["/"], ["/"]), h = socialFigures(r);
    expect(feedSummary(r)).toEqual({ viewers: 4, stopped: 0, more: 0, watched: 0, sound: 0, liked: 0, commented: 0, shared: 0, engaged: 0, clicked: 0, hid: 0, video: false, comments: [] });
    expect(h).toContain("What viewers did in the feed");
    expect(h).toContain("Nobody tapped, liked or opened it.");
    expect(h).toContain("<b>0 of 4</b>");
    expect(h).toContain(escapeHtml(KINDS.socialAd!.caveat!));
    expect(h).not.toMatch(/NaN|undefined/);
    expect(socialFigures(group(ad, ["/own/like"]))).not.toContain("Nobody tapped");
  });
  it("shows what they wrote as typed, and the video rows only for a video", () => {
    const r = group(post, [{ path: "/own/comment", type: "<script>alert(1)</script>" }, "/own/comment/sent"], ["/", { path: "/own/comment", type: "not posted" }]), h = socialFigures(r);
    expect(feedSummary(r)!.comments).toEqual([{ persona: people[0], text: "<script>alert(1)</script>" }]);
    expect(h).toContain("What they wrote");
    expect(h).toContain("&lt;script&gt;");
    expect(h).not.toContain("<script");
    expect(h).not.toContain("not posted");
    expect(h).not.toContain("Watched past 3 seconds");
    expect(socialFigures(group(subject("socialAd", { files: [file("a.mp4", "video/mp4")] }), ["/"]))).toMatch(/Watched past 3 seconds[\s\S]*Turned the sound on/);
  });
  it("someone who hid it did something, and a test nobody finished has no part", () => {
    expect(socialFigures(group(ad, ["/own/hide"], ["/"]))).toMatch(/Did nothing with it<\/span>.*?<b>1 of 2<\/b>/);
    const none = run(ad, [failed(visit(["/"]))]);
    expect(socialPart(none)).toBeNull();
    expect(socialFigures(none)).toBe("");
    for (const s of [undefined, subject("newsletter"), subject("searchAd")]) expect(socialPart(group(s, ["/"]))).toBeNull();
  });
  it("counts who noticed it first, and never claims to know who scrolled past", () => {
    const r = run(ad, [visit(["/"], people[0], true), visit(["/"], people[1], false), visit(["/own/like"], people[2], false)]), h = socialFigures(r);
    expect(h).toMatch(/<div class=rf-units><div><span[^>]*>Noticed it<\/span>.*?<b>2 of 3<\/b><\/div><div><span[^>]*>Did something with it<\/span>.*?<b>1 of 3<\/b><\/div><div><span[^>]*>Did nothing with it<\/span>.*?<b>2 of 3<\/b>/);
    const v = feedVersusFigures([r, group(ad, ["/"], ["/"], ["/"])], ["A", "B"]);
    expect(v).toMatch(/Noticed it<\/th><td><b>2<\/b> of 3<\/td><td><b>3<\/b> of 3<\/td><\/tr><tr><th>Did something with it/);
    for (const x of [h, v]) expect(x).not.toMatch(/scrolled past|stopped/i);
  });
  it("compares only people who finished every side", () => {
    const a = group(ad, ["/own/like"], ["/ad/own"], ["/"]), b = group(ad, ["/"], ["/own/more"], ["/"]), c = group(ad, ["/"], ["/"], ["/own/share"]);
    b.visits[1] = failed(b.visits[1]!);
    const v = feedVersus([a, b, c])!;
    expect(v.dropped).toBe(1);
    expect(v.sides).toEqual([{ stopped: 1, engaged: 1, clicked: 0 }, { stopped: 0, engaged: 0, clicked: 0 }, { stopped: 1, engaged: 1, clicked: 0 }]);
    expect(v.people).toEqual([{ persona: people[0], stopped: [true, false, false] }, { persona: people[2], stopped: [false, false, true] }]);
    expect(feedVersus([a])).toBeNull();
    expect(feedVersus([a, group(subject("banner"), ["/"])])).toBeNull();
    const h = feedVersusFigures([a, b, c], ["A", "B <i>", "C"]);
    expect(h).toContain("1 viewer left out, because they didn’t finish every side.");
    expect(h).toContain("B &lt;i&gt;");
    expect(h).toContain("<b>1</b> of 2");
    expect(h).toContain(escapeHtml(KINDS.socialAd!.caveat!));
    expect(feedVersusFigures([a], ["A"])).toBe("");
    const nobody = feedVersusFigures([run(ad, [failed(visit(["/"]))]), a], ["A", "B"]);
    expect(nobody).toContain("Nobody finished every side");
    expect(nobody).not.toMatch(/NaN|of 0/);
  });
});

describe("the article", () => {
  const banners = subject("banner", { files: [file("a.png"), file("notes.txt", "text/plain"), file("b.png"), file("c.png")], fields: { sizes: "300x250,-,1456x180,301x250" } });
  it("counts each banner clicked, and no other ad", () => {
    expect(bannerActs(visit(["/ad/own/2", "/ad/3"]))).toEqual({ clicked: [2], others: 1 });
    expect(bannerActs(visit(["/", "/ad/own/3", "/ad/own/1", "/ad/own/3"]))).toEqual({ clicked: [3, 1], others: 0 });
    expect(bannerActs(visit(["/", "/ad/2", "/ad/2", "/more/1", "/more/2"]))).toEqual({ clicked: [], others: 3 });
    // A banner's number is its place among all the files, so a file that isn't a picture leaves a gap.
    const r = group(banners, ["/ad/own/3"], ["/ad/own/1", "/ad/own/3"], ["/ad/2"], ["/"]);
    r.visits = r.visits.map((v, i) => ({ ...v, device: i < 2 ? "desktop" : "phone" }));
    // The wide one has no place on a phone, and the odd size has none anywhere.
    expect(bannerSummary(r)).toEqual({ readers: 4, clicked: 2, others: 1, sizes: [{ name: "Medium rectangle", slot: "300x250", clicked: 1, shown: 4 }, { name: "Leaderboard", slot: "728x90", clicked: 2, shown: 2 }, { name: "301x250", slot: null, clicked: 0, shown: 0 }] });
    expect(bannerSummary(group(ad, ["/"]))).toBeNull();
    const h = socialFigures(r);
    expect(h).toContain("What readers did on the article");
    expect(h).toMatch(/Medium rectangle, 300 × 250<\/span>.*?<b>1 of 4 who could see it<\/b>/);
    expect(h).toMatch(/Leaderboard, 728 × 90<\/span>.*?<b>2 of 2 who could see it<\/b>/);
    expect(h).toMatch(/301x250<\/span><span[^>]*><\/span><b>Not shown<\/b>/);
    expect(h).not.toMatch(/NaN|of 0/);
    const phone = r.visits[3]!, wide = { ...r.setup, subject: subject("banner", { fields: { sizes: "728x90" } }) };
    expect(didLine(wide, phone)).toBe("  on the article: was shown no banner");
    expect(didLine(wide, { ...phone, device: "desktop" })).toBe("  on the article: clicked no banner");
    expect(didLine(wide, { ...visit(["/", "/ad/2", "/more/1"]), device: "desktop" })).toBe("  on the article: clicked no banner, clicked 2 other links or ads");
    expect(h).toMatch(/Clicked something else<\/span>.*?<b>1 of 4<\/b>/);
    expect(h).toMatch(/Clicked a banner<\/span>.*?<b>2 of 4<\/b>/);
    expect(h).toContain(escapeHtml(KINDS.banner!.caveat!));
  });
});

describe("a set of banners too big for one page", () => {
  it("counts who was shown each one, by the turn each reader's page was drawn for", () => {
    const sizes = ["300x250", "336x280", "728x90", "970x250", "160x600", "300x600"], big = subject("banner", { files: sizes.map((s) => file(`${s}.png`)), fields: { sizes: sizes.join(","), seed: "one" } });
    const r = group(big, ...Array.from({ length: 6 }, () => ["/"])), kind = KINDS.banner!, was = kind.rotates;
    r.visits = r.visits.map((v) => ({ ...v, device: "desktop" }));
    const shown = () => bannerSummary(r)!.sizes.map((s) => s.shown);
    try {
      kind.rotates = true;
      expect(shown()).toEqual(sizes.map((_, i) => r.visits.filter((_v, turn) => bannersShown(big, "desktop", turn).includes(i + 1)).length));
      // Without turns of their own, everyone's page is the first one.
      kind.rotates = undefined;
      expect(shown()).toEqual(sizes.map((_, i) => (bannersShown(big, "desktop", 0).includes(i + 1) ? 6 : 0)));
    } finally { kind.rotates = was; }
  });
});

describe("the profile", () => {
  it("counts who followed, opened and wrote", () => {
    expect(profileActs(visit(["/follow", "/post/1", "/post/2"]))).toEqual({ more: false, linked: false, followed: true, messaged: false, posts: 2 });
    const r = group(subject("profile"), ["/", "/follow", "/link"], ["/more"], ["/", "/message", "/post/1"], ["/"]);
    expect(profileSummary(r)).toEqual({ visitors: 4, followed: 1, linked: 1, messaged: 1, opened: 1, more: 1, nothing: 1 });
    const h = socialFigures(r);
    for (const row of ["Followed", "Opened the link", "Opened a message", "Opened a post", "Read the whole description", "Did none of these"]) expect(h).toContain(row);
    expect(h).toContain("What visitors did on the profile");
    expect(profileSummary(group(ad, ["/"]))).toBeNull();
  });
});

describe("the screens", () => {
  const design = subject("prototype", { files: [file("1.png"), file("2.png"), file("3.png")] });
  it("says how far each person got", () => {
    expect(screenActs(visit(["/", "/s/2", { path: "/s/3", dead: true }]))).toEqual({ reached: 3, finished: false, dead: 1 });
    expect(screenActs(visit(["/", "/s/2", "/s/3", "/end"]))).toEqual({ reached: 3, finished: true, dead: 0 });
    expect(screenActs(visit([{ path: "/", type: "x", dead: true }]))).toEqual({ reached: 1, finished: false, dead: 0 });
  });
  it("shows where people left, up to the furthest screen", () => {
    const r = group(design, ["/", "/s/2", "/s/3", "/end"], ["/", "/s/2", "/s/3", "/s/2"], ["/"]);
    expect(screensSummary(r)).toEqual({ visitors: 3, finished: 1, screens: [{ n: 1, saw: 3, leftHere: 1 }, { n: 2, saw: 2, leftHere: 1 }, { n: 3, saw: 2, leftHere: 0 }] });
    const h = socialFigures(r);
    expect(h).toContain("How far visitors got");
    expect(h).toContain("Reached the last screen");
    expect(h).toContain("2 of 3 saw it, 1 left here");
  });
  it("names the screens that couldn't be shown, whoever came to them, and doesn't count them as seen", () => {
    const r = group(design, ["/", "/s/2", "/s/3"], ["/", "/s/2"], ["/"]);
    expect(screensMissing(r)).toEqual([]);
    for (const v of r.visits) v.steps = v.steps.map((s) => (s.url.endsWith("/s/2") ? { ...s, pageTitle: missingScreen(2) } : s));
    expect(screensMissing(r)).toEqual([{ n: 2, name: "2.png" }]);
    const h = socialFigures(r);
    expect(h).toMatch(/Screen 2<\/span>.*?<b>Couldn’t be shown, \d left here<\/b>/);
    expect(h).toContain("2.png");
    expect(h).not.toContain("2 of 3 saw it");
    expect(didLine(r.setup, r.visits[1]!)).toBe("  in the prototype: reached screen 2, came to screen 2, which couldn't be shown (a fault of the test, not of the design)");
    // After a PDF, a screen's number doesn't say which file it was.
    r.setup.subject = subject("prototype", { files: [file("deck.pdf", "application/pdf"), file("2.png")] });
    expect(screensMissing(r)).toEqual([{ n: 2, name: null }]);
    expect(screensMissing(group(ad, ["/"]))).toEqual([]);
  });
  it("a prototype on the open web has no screens to count", () => {
    const live = group(subject("prototype", { files: [], link: "https://x.example/p" }), ["/s/2"]);
    expect(screensSummary(live)).toBeNull();
    expect(socialPart(live)).toBeNull();
    expect(didLine(live.setup, live.visits[0]!)).toBeNull();
  });
});

describe("the analyst's line", () => {
  const line = (s: Subject | undefined, ...p: At[]) => { const r = group(s, p); return didLine(r.setup, r.visits[0]!); };
  it("says only what happened, and names the step where they did it", () => {
    expect(line(ad, "/", "/", "/", "/own/watch", "/own/like", { path: "/own/comment", type: "So good" }, "/own/comment/sent")).toBe("  in the feed: first tapped it at step 2, watched past 3 seconds, liked it, wrote “So good”");
    expect(line(ad, "/", "/", "/ad/own")).toBe("  in the feed: first tapped it at step 1, tapped through at step 1");
    expect(line(ad, "/", "/own/more", "/", "/ad/own")).toBe("  in the feed: first tapped it at step 0, read the whole text, tapped through at step 2");
    expect(line(ad, "/")).toBe("  in the feed: did nothing with it");
    expect(line(ad, "/", "/post/1", "/post/2")).toBe("  in the feed: did nothing with it, tapped 2 other posts");
    expect(line(ad, "/", "/own/hide")).toBe("  in the feed: hid it");
    expect(line(ad, "/", { path: "/own/comment", type: "Hm" })).toBe("  in the feed: first tapped it at step 0, started a comment and didn't post it");
    const banners = subject("banner", { fields: { sizes: "300x250" } });
    expect(line(banners, "/", "/ad/own/1")).toBe("  on the article: clicked the 300x250 banner");
    expect(line(banners, "/", "/ad/2")).toBe("  on the article: clicked no banner, clicked 1 other link or ad");
    expect(line(subject("profile"), "/", "/follow", "/link")).toBe("  on the profile: followed, opened the link");
    expect(line(subject("profile"), "/")).toBe("  on the profile: only looked");
    expect(line(subject("prototype"), "/", { path: "/s/4", dead: true }, { path: "/s/4", dead: true })).toBe("  in the prototype: reached screen 4, 2 clicks did nothing");
    expect(line(subject("prototype"), "/", "/end")).toBe("  in the prototype: reached screen 1, reached the end");
    for (const s of [undefined, subject("page"), subject("newsletter"), subject("searchAd")]) expect(line(s, "/", "/own/like")).toBeNull();
  });
});

describe("people who never noticed it", () => {
  /** `saw` who noticed it and rated it, and `missed` who didn't and gave a 1 to everything. */
  const mixed = (s: Subject, saw: number, missed: number, path = "/"): Run => {
    const r = run(s, people.slice(0, saw + missed).map((p, i) => {
      const v = visit(["/", path], p, i < saw), m = i < saw ? 5 : 1;
      return { ...v, leaveReason: "satisfied" as const, interview: { ...v.interview!, clarity: m, ease: m, trust: m, would_return: m } };
    }));
    return { ...r, audit: undefined, analysis: { ...base.analysis!, understood: r.visits.map((v) => v.id), features: [], findings: [], strengths: [], unsure: undefined } };
  };
  const all = [["socialAd", "viewers", "ad"], ["socialPost", "viewers", "post"], ["banner", "readers", "ad"]] as const;
  test.each(all)("a %s leaves them out of clarity and trust", (type, who, it) => {
    const r = mixed(subject(type), 4, 2), card = scorecard(r)!;
    expect(judged(r)).toHaveLength(4);
    expect(card.scores.find((s) => s.id === "clarity")!.value).toBe(100);
    expect(card.scores.find((s) => s.id === "trust")!).toMatchObject({ value: 100, basis: `The trust rating of ${who} who noticed the ${it}.` });
    expect(executive(r)!.people).toMatchObject({ of: 6, understood: 4, noticed: 4 });
    expect(groupRows("device", r).reduce((n, g) => n + g.noticed!, 0)).toBe(4);
    expect(reportHtml(r)).toContain(it === "ad" ? "Could say what it offers" : "Could say what it was for");
    if (it === "post") expect(reportHtml(r)).not.toContain("Could say what it offers");
    for (const h of [overview(r), reportHtml(r)]) { expect(h).toContain("of the 4 who noticed it"); expect(h).not.toMatch(/NaN|searcher/); }
  });
  test.each(all)("a %s most people missed has no grade and leads with that", (type, who, it) => {
    const r = mixed(subject(type), 2, 6), none = `No grade: too few ${who} noticed the ${it}.`, few = unnoticed(r)!;
    expect(noGrade(r)).toBe(none);
    expect(scorecard(r)).toBeNull();
    expect(few).toMatchObject({ missed: 6, of: 8, headline: `6 of 8 ${who} didn’t notice your ${it}.` });
    expect(few.advice).not.toMatch(/search/);
    for (const h of [overview(r), reportHtml(r), slidesHtml(r), chatSummary(r).text]) expect(h).toContain(none);
    const draft = { headline: "It is unclear", summary: "", understood: [], features: [], findings: [], strengths: [], group_notes: [], earlier: [], check_with_people: [] };
    expect(clean(draft, r, base.site!).headline).toBe(few.headline);
  });
  it("doing something to it is noticing it, whatever they say afterwards", () => {
    for (const path of ["/ad/own", "/own/like", "/own/comment", "/own/share", "/own/profile", "/own/more", "/own/hide", "/ad/own/2"]) expect([path, noticedAd(visit(["/", path], people[0], false))]).toEqual([path, true]);
    for (const path of ["/", "/post/1", "/ad/2"]) expect([path, noticedAd(visit(["/", path], people[0], false))]).toEqual([path, false]);
  });
  it("a profile and a prototype count everyone: nobody was asked whether they noticed", () => {
    for (const type of ["profile", "prototype"] as const) {
      const r = mixed(subject(type), 2, 6);
      expect(judged(r)).toHaveLength(8);
      expect([noGrade(r), unnoticed(r)]).toEqual([null, null]);
      expect(executive(r)!.people.noticed).toBeUndefined();
    }
  });
  it("the report's words fit a feed and an article", () => {
    expect(reportWords(mixed(post, 4, 0))).toMatchObject({ got: "could say what the post was for", left: "Left the feed", it: "post", hides: true, serp: false });
    expect(reportWords(mixed(subject("banner"), 4, 0))).toMatchObject({ got: "could say what the ad offers", left: "Left the article", it: "ad", hides: true });
    expect(reportWords(base)).toMatchObject({ left: "Left the site", hides: false, middle: null });
    expect(overview(mixed(post, 4, 0, "/ad/own"))).toContain("tapped through");
    expect(overview(mixed(post, 4, 0))).not.toContain("such as Sign up");
  });
});

describe("the exported report", () => {
  const plain = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  const film = (type: "socialAd" | "socialPost", feed: string) => subject(type, { files: [file("a.mp4", "video/mp4")], fields: { feed } });
  const design = subject("prototype", { files: [file("1.png"), file("2.png")] }), live = subject("prototype", { files: [], link: "https://x.example/p" });
  const all: [string, Run, string][] = [
    ["social ad", group(ad, ["/", "/own/like"], ["/"], ["/"]), "In the feed"], ["social post", group(post, ["/", "/own/share"], ["/"], ["/"]), "In the feed"],
    ["banner", group(subject("banner", { fields: { sizes: "300x250" } }), ["/", "/ad/own/1"], ["/"], ["/"]), "On the article"],
    ["profile", group(subject("profile"), ["/", "/follow"], ["/"], ["/"]), "On the profile"], ["prototype", group(design, ["/", "/s/2", "/end"], ["/"], ["/"]), "Through the screens"],
  ];
  it.each(all)("a %s has its own section, and says what it can't tell once", (_, r, title) => {
    for (const quick of [false, true]) {
      const h = reportHtml({ ...r, setup: { ...r.setup, quick } });
      expect(h).toContain(`<h2>${title}</h2>`);
      expect(h.split(escapeHtml(kindOf(r.setup).caveat!))).toHaveLength(2);
      expect(h).not.toMatch(/NaN|undefined/);
    }
    expect(reportHtml(r, { parts: ["findings"] })).not.toContain(`<h2>${title}</h2>`);
  });
  it("other kinds and a prototype on the open web have no such section", () => {
    for (const s of [undefined, subject("page"), subject("newsletter"), subject("searchAd"), live]) expect(reportHtml(group(s, ["/"], ["/"], ["/"]))).not.toMatch(/<h2>(?:In the feed|On the article|On the profile|Through the screens)<\/h2>/);
  });
  it("words typed in a comment and a file's name are shown and never run", () => {
    const bad = '"><img src=x onerror=alert(1)>', r = group(ad, ["/", { path: "/own/comment", type: bad }, "/own/comment/sent"], ["/"], ["/"]);
    expect(reportHtml(r)).toContain(escapeHtml(bad));
    expect(reportHtml(r)).not.toContain("<img src=x");
    const lost = group(subject("prototype", { files: [file("1.png"), file(bad)] }), ["/", "/s/2"], ["/"], ["/"]);
    lost.visits[0]!.steps[1]!.pageTitle = missingScreen(2);
    expect(reportHtml(lost)).toContain(escapeHtml(bad));
    expect(reportHtml(lost)).not.toContain("<img src=x");
  });
  it("nobody doing anything with it is said to be the finding", () => {
    expect(plain(reportHtml(group(ad, ["/"], ["/"], ["/"])))).toContain("Nobody tapped, liked or opened it. That is the finding.");
  });
  it("people who left before reaching it aren't said to have missed it, and the ad isn't blamed", () => {
    // Seven people: the first `gone` never had it on their screen, and `blind` more didn't notice it.
    const seven = (s: Subject, gone: number, blind = 0) => { const r = group(s, ...Array.from({ length: 7 }, (): At[] => ["/"])); r.visits = r.visits.map((v, i) => ({ ...v, onScreen: i >= gone, interview: { ...v.interview!, noticed: i >= gone + blind, intent: "act_now" as const } })); return r; };
    const r = seven(ad, 4), few = unnoticed(r)!;
    expect(few).toMatchObject({ headline: "4 of 7 viewers left before reaching your ad.", advice: "Test again with more viewers, so that enough of them reach it." });
    expect(few.told).toContain("4 of 7 viewers left before the ad was on their screen.");
    expect(noGrade(r)).toBe("No grade: too few viewers reached the ad.");
    expect(didLine(r.setup, r.visits[0]!)).toBe("  in the feed: left before the post was on their screen");
    expect(didLine(r.setup, r.visits[6]!)).toBe("  in the feed: did nothing with it");
    for (const h of [overview(r), reportHtml(r), slidesHtml(r), chatSummary(r).text]) expect(h).not.toMatch(/didn’t notice|stronger picture/i);
    expect(reportHtml({ ...r, setup: { ...r.setup, quick: true } })).toContain("Left before reaching the ad");
    expect(unnoticed(seven(post, 3, 1))!.summary).toContain("1 more reached it and didn’t notice it.");
    // Most of them reached it, so it was missed.
    expect(unnoticed(seven(post, 1, 4))).toMatchObject({ headline: "5 of 7 viewers didn’t notice your post.", advice: "Give it a stronger picture or first line, then test again." });
    expect(unnoticed(seven(post, 1, 4))!.summary).toContain("1 of them left before reaching it.");
    // Doing something with it is having reached it, whatever was looked at.
    expect(didLine(r.setup, { ...visit(["/", "/own/like"]), onScreen: false })).toContain("liked it");
    // Would act now, of those who noticed it.
    expect(signals(r)).toMatchObject({ people: 7, acted: 3 });
  });
  it("nobody reaching it isn't a finding about it", () => {
    const r = group(ad, ["/"], ["/"], ["/"]);
    r.visits = r.visits.map((v) => ({ ...v, onScreen: false }));
    expect(plain(reportHtml(r))).not.toContain("That is the finding");
    expect(plain(reportHtml(r))).toContain("3 of 3 viewers left before reaching it.");
  });
  it("the export has the same rows as the card", () => {
    expect(plain(reportHtml(group(ad, ["/", "/own/like", "/own/share"], ["/"], ["/"])))).toContain("Liked, commented or shared 1 of 3");
    const h = plain(reportHtml(group(subject("profile"), ["/"], ["/"], ["/"])));
    expect(h.indexOf("Opened a post")).toBeLessThan(h.indexOf("Opened a message"));
    const lost = group(design, ["/", "/s/2"], ["/"], ["/"]);
    lost.visits[0]!.steps[1]!.pageTitle = missingScreen(2);
    expect(plain(reportHtml(lost))).toContain("Couldn’t be shown, 1 left here");
  });
  it("counts who left before it was on their screen, only when that was looked at", () => {
    const r = group(ad, ["/"], ["/"], ["/"], ["/ad/own"]);
    expect(leftBefore(r)).toBeNull();
    expect(plain(reportHtml(r))).not.toContain("before reaching");
    r.visits = r.visits.map((v, i) => ({ ...v, onScreen: i > 0 }));
    expect(leftBefore(r)).toBe(1);
    // Someone who never had it on screen can't have noticed it, whatever they say.
    expect(judged(r)).toHaveLength(3);
    expect(plain(reportHtml(r))).toContain("1 of 4 viewers left before reaching it.");
    r.visits = r.visits.map((v) => ({ ...v, onScreen: true }));
    expect(plain(reportHtml(r))).not.toContain("before reaching");
    expect(leftBefore(group(subject("banner"), ["/"]))).toBeNull();
  });
  it("a picture or a video in a photo or video feed is said to have stood out", () => {
    const says = "Yours was the only real picture or video in this feed, so more people may have noticed it here than in a real one.", has = (s: Subject) => plain(reportHtml(group(s, ["/"], ["/"], ["/"]))).includes(says);
    for (const s of [ad, post, film("socialAd", "video"), film("socialPost", "photo")]) expect(has(s)).toBe(true);
    for (const s of [subject("socialPost", { files: [] }), subject("socialAd", { fields: { feed: "work" } }), subject("socialPost", { fields: { feed: "short" } }), subject("banner")]) expect(has(s)).toBe(false);
  });
  it("says how each type was played", () => {
    const how = (s: Subject | undefined) => method(group(s, ["/"])).join(" ");
    expect(how(ad)).toContain("The feed and its other posts are made up");
    expect(how(ad)).not.toContain("video");
    expect(how(film("socialAd", "video"))).toContain("The video was shown as still pictures with its captions, not played.");
    expect(how(subject("banner"))).toContain("The article and its other ads are made up");
    expect(how(subject("profile"))).toContain("nobody was followed or sent a message");
    expect(how(design)).toContain("a click anywhere on a screen went to the next one");
    expect(how(live)).toContain("opened from its share link");
    for (const s of [ad, post, subject("banner"), subject("profile"), design]) expect(how(s)).not.toContain("nothing was bought");
  });
  it("its checks are never called measured pages or part of the grade", () => {
    for (const [name, r] of all) {
      const h = reportHtml(r);
      expect([name, h.includes("Checked by climbOS: ")]).toEqual([name, true]);
      for (const x of [h, slidesHtml(r)]) expect(x).not.toMatch(/Measured by climbOS on|of 100 on \d|and from measured checks/);
    }
    expect(reportHtml(base)).toContain("Measured by climbOS on");
  });
  it("a posted comment isn't called a final button", () => {
    const r = group(ad, ["/", { path: "/own/comment", type: "Hi", stopped: "Post" }], ["/"], ["/"]);
    expect(overview(r)).toContain("Posted a comment");
    expect(overview(r)).not.toContain("Pressed a final button");
  });
});
