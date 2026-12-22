// The overview card of a social ad, a post, banners, a profile and a design's screens, and the rest of the report in their words.
import { describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { completed, missingScreen, reportWords, type Run, type Subject, type SubjectFile, type Visit } from "@climbos/engine";
import { askedOf, cardOf, cardsHtml } from "@/lib/visitor-cards";
import { matrix, type Part } from "@/lib/study";
import { studySummary } from "@/lib/study-summary";
import { Groups, Technical } from "./report";
import { SocialCard } from "./social-card";

vi.mock("server-only", () => ({}));
const example = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run };
const host = "https://scene.climbos.invalid";
type At = string | { path: string; type?: string; stopped?: string };
const file = (name: string, mime = "image/png"): SubjectFile => ({ name, mime, size: 1, asset: name } as SubjectFile);
const subject = (type: Subject["type"], over: Partial<Subject> = {}): Subject => ({ type, title: "Larkfield", text: "Fresh words", files: [file("a.png")], fields: { name: "Larkfield", feed: "photo", seed: "one", finalUrl: "https://larkfield.example/" }, ...over });
const finished = completed(example.run);
/** The examples run as another test, one finished person for each list of pages. `noticed` says who noticed it. */
const run = (s: Subject | undefined, paths: At[][], noticed: (i: number) => boolean = () => true): Run => {
  const visits = paths.map((path, i): Visit => {
    const v = finished[i % finished.length]!, id = `v${i}`;
    return { ...v, id, device: "desktop", persona: { ...v.persona, id }, interview: { ...v.interview!, noticed: noticed(i) }, steps: path.map((a, n) => {
      const at = typeof a === "string" ? { path: a } : a, act = v.steps[0]!.act;
      return { ...v.steps[0]!, index: n, url: host + at.path, stoppedAt: at.stopped, act: at.type ? { ...act, action: "type", text: at.type } : { ...act, action: "click" } } as Visit["steps"][number];
    }) };
  });
  return { ...example.run, setup: { ...example.run.setup, devices: "desktop", subject: s, personas: visits.map((v) => v.persona) }, visits, analysis: { ...example.run.analysis!, understood: visits.map((v) => v.id) } };
};
const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const html = (r: Run) => renderToStaticMarkup(<SocialCard run={r} />), said = (r: Run) => text(html(r));
const idle = (n: number) => Array.from({ length: n }, () => ["/"] as At[]);
const five = ["socialAd", "socialPost", "banner", "profile", "prototype"] as const;

describe("the card of a feed", () => {
  const comment: At[] = ["/", { path: "/own/comment", type: "<b>nice</b>" }, "/own/comment/sent"];
  const ten = run(subject("socialAd"), [["/", "/own/like"], ["/", "/ad/own"], comment, ["/", "/own/more"], ["/", "/own/hide"], ...idle(5)]);
  test("counts each act out of everyone who finished", () => {
    const s = said(ten);
    for (const line of ["In the feed", "Did something with it 4 of 10", "Liked, commented or shared 2 of 10", "Tapped through 1 of 10", "Noticed it 10 of 10", "Did nothing with it 5 of 10", "Read the whole text 1 of 10", "Hid it 1 of 10"]) expect(s).toContain(line);
  });
  test("shows a comment as words, never as a tag", () => {
    expect(html(ten)).toContain("&lt;b&gt;nice&lt;/b&gt;");
    expect(html(ten)).not.toContain("<b>nice");
    expect(said(ten)).toContain("What they wrote");
    expect(said(run(subject("socialAd"), idle(3)))).not.toContain("What they wrote");
  });
  test("nobody doing anything is a sentence, with zeros under it", () => {
    const s = said(run(subject("socialPost"), idle(4)));
    expect(s).toContain("Nobody tapped, liked or opened it. That is the finding.");
    expect(s).toContain("Did something with it 0 of 4");
    expect(s).not.toMatch(/NaN|undefined/);
    expect(said(ten)).not.toContain("That is the finding");
    // Nobody reached it, so that says nothing about it.
    const none = run(subject("socialPost"), idle(4));
    expect(said({ ...none, visits: none.visits.map((v) => ({ ...v, onScreen: false })) })).not.toContain("That is the finding");
  });
  test("only a video has seconds and sound", () => {
    const video = said(run(subject("socialPost", { files: [file("a.mp4", "video/mp4")] }), [["/", "/own/watch/sound"], ["/"]]));
    expect(video).toContain("Watched past 3 seconds 1 of 2");
    expect(video).toContain("Turned the sound on 1 of 2");
    expect(said(ten)).not.toMatch(/3 seconds|sound/);
  });
  test("says who left before reaching it and that a photograph stood out, when that is known", () => {
    const stood = "Yours was the only real picture or video in this feed, so more people may have noticed it here than in a real one.";
    expect(said(ten)).toContain(stood);
    expect(said(run(subject("socialPost", { files: [] }), idle(2)))).not.toContain(stood);
    expect(said(ten)).not.toContain("before reaching");
    expect(said({ ...ten, visits: ten.visits.map((v, i) => ({ ...v, onScreen: i < 7 })) })).toContain("3 of 10 viewers left before reaching it.");
  });
});

describe("the other cards", () => {
  test("banners count clicks out of who could see each size", () => {
    const s = said(run(subject("banner", { files: [file("a.png"), file("b.png")], fields: { sizes: "300x250,300x600", seed: "one" } }), [["/", "/ad/own/1"], ["/", "/ad/2"], ["/"]]));
    expect(s).toContain("On the article");
    expect(s).toContain("Clicked a banner 1 of 3");
    expect(s).toContain("Clicked something else 1 of 3");
    expect(s).toMatch(/300 × 250 (?:\d of \d who could see it|Not shown)/);
  });
  test("a profile counts what visitors did", () => {
    const s = said(run(subject("profile"), [["/", "/follow", "/link"], ["/", "/post/1"], ["/"]]));
    for (const line of ["On the profile", "Followed 1 of 3", "Opened the link 1 of 3", "Opened a post 1 of 3", "Opened a message 0 of 3", "Did none of these 1 of 3"]) expect(s).toContain(line);
  });
  test("screens say who got to each and who left there, and name one that couldn't be shown without a count", () => {
    const design = subject("prototype", { files: [file("1.png"), file("two.png"), file("3.png")] }), r = run(design, [["/", "/s/2", "/s/3", "/end"], ["/", "/s/2"], ["/"]]), s = said(r);
    for (const line of ["Through the screens", "Reached the last screen 1 of 3", "Screen 1 3 of 3 saw it, 1 left here", "Screen 2 2 of 3 saw it, 1 left here", "Screen 3 1 of 3 saw it, 0 left here"]) expect(s).toContain(line);
    for (const v of r.visits.slice(0, 2)) v.steps[1]!.pageTitle = missingScreen(2);
    expect(said(r)).toContain("Screen 2 Couldn’t be shown");
    expect(said(r)).toContain("2 (two.png)");
    expect(said(r)).not.toContain("2 of 3 saw it");
  });
  test("nothing for a prototype on the open web, another kind, or a test nobody finished", () => {
    for (const s of [undefined, subject("newsletter"), subject("searchAd"), subject("prototype", { files: [], link: "https://x.example/p" })]) expect(html(run(s, idle(2)))).toBe("");
    for (const type of five) expect(html(run(subject(type), []))).toBe("");
  });
  test("what simulated people can't tell is left to the top of the page", () => {
    for (const type of five) { const r = run(subject(type), idle(2)); expect(html(r)).not.toBe(""); expect(said(r)).not.toContain(reportWords(r).caveat!.slice(0, 40).replaceAll("'", "’")); expect(said(r)).not.toMatch(/predict/); }
  });
});

describe("the rest of the report", () => {
  test.each([["socialPost", "post", "Could say what it was for", "viewers"], ["socialAd", "ad", "Could say what it offers", "viewers"], ["banner", "ad", "Could say what it offers", "readers"]] as const)("the groups of a %s leave out who never noticed it", (type, it, got, who) => {
    const s = text(renderToStaticMarkup(<Groups run={run(subject(type), idle(4), (i) => i < 2)} kinds={["device"]} />));
    expect(s).toContain(`Noticed the ${it} ${got} Problem exits`);
    expect(s).toContain(`come only from ${who} who noticed the ${it}.`);
  });
  test("a profile's groups have no such column", () => expect(text(renderToStaticMarkup(<Groups run={run(subject("profile"), idle(2))} kinds={["device"]} />))).toContain("Visitors Understood Problem exits"));
  test("the checks aren't called measured pages", () => {
    for (const type of five) {
      const s = text(renderToStaticMarkup(<Technical run={run(subject(type), idle(2))} place="cloud" />));
      expect(s).toMatch(/^Checked by climbOS: the .+ These checks don’t count toward the grade\./);
      expect(s).not.toContain("Measured by climbOS");
    }
  });
  test("a card has no marks from someone who missed the post", () => {
    const r = run(subject("socialPost"), idle(2), (i) => i === 0), [saw, missed] = r.visits, asked = askedOf(r);
    expect(cardOf(saw!, asked).ratings).toContain("would stop on its next one");
    expect(cardOf(saw!, asked).said[0]![0]).toBe("What the post was for");
    expect(cardOf(missed!, asked).ratings).toBe("Didn’t notice the post.");
    expect(cardOf({ ...missed!, onScreen: false }, asked).ratings).toBe("Left before reaching the post.");
    expect(text(cardsHtml(r.visits, "Larkfield", asked).replace(/<style>[\s\S]*<\/style>/, ""))).not.toMatch(/visitor|searcher|the site|the ad/i);
    expect(cardOf(saw!, askedOf(run(subject("profile"), idle(1)))).said[0]![0]).toBe("Thought the profile was for");
  });
  test("a card has no marks from someone whose AI answer never named the brand", () => {
    const answer = (words: string) => ({ question: "Which one?", answer: words, sources: [], searches: 0, at: "2026-12-22T10:00:00Z", model: "m" });
    const r = { ...run(subject("aiAnswer"), idle(2)), answers: { v0: answer("Take Larkfield."), v1: answer("Take another.") } }, [told, untold] = r.visits, asked = askedOf(r);
    expect(cardOf(untold!, asked).ratings).toBe("The answer didn’t name it.");
    expect(cardOf(told!, asked).ratings).not.toBe("The answer didn’t name it.");
  });
  test("a test of several audiences counts only those who noticed it", () => {
    const of = (n: number): Part[] => [{ name: "Owners", set: "a", uuid: "1", run: run(subject("socialPost"), idle(4), (i) => i < n) }], cells = (n: number) => Object.fromEntries(matrix(of(n)).map((m) => [m.measure.title, m.cells[0]!.text]));
    expect(cells(2)).toMatchObject({ "Could say what the post was for": "2 of 2" });
    expect(cells(2)).toHaveProperty("Would stop on its next one");
    expect(cells(0).Clarity).toBe("Nobody noticed the post");
    expect(studySummary(of(2), [])!.people).toMatchObject({ who: "Viewers", of: 4, noticed: 2 });
    expect(studySummary(of(0), [])!.people.line).toMatch(/^Nobody noticed the post\. \d of all 4/);
    expect(studySummary([{ ...of(2)[0]!, run: run(subject("profile"), idle(2)) }], [])!.people.line).toContain("understood what the profile is for");
  });
});
