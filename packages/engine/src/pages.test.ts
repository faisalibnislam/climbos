// climbOS's made-up pages have addresses of their own. Reports say in words what each page was, and never show the address.
import { describe, expect, it } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import { pageTold, scenePage } from "./pages.ts";
import { fixPrompt, fixTask, goal, maps, pageMaps, pageOf, reportHtml, transcript, versusHtml } from "./index.ts";
import { slidesHtml } from "./slides.ts";
import { completed, type Run, type Setup, type Subject, type SubjectType } from "./types.ts";

const base = (raw as any).run as Run, HOST = "https://scene.climbos.invalid";
const file = (name: string, mime = "image/png", size: [number, number] = [728, 90]) => ({ name, mime, asset: name, size }) as never;
const subject = (type: SubjectType, more: Partial<Subject> = {}): Subject => ({ type, title: "Larkfield Boots", files: [], fields: {}, ...more }) as Subject;
const setup = (s: Subject): Setup => ({ ...base.setup, url: `${HOST}/`, subject: s });
const names = (s: Subject, paths: string[]) => paths.map((p) => scenePage(setup(s), `${HOST}${p}`));

/** Every path each scene can end on, and a run whose people walked all of them. */
const PATHS: [Subject, string[]][] = [
  [subject("socialAd"), ["/", "/ad/own", "/own/more", "/own/watch", "/own/watch/sound", "/own/slide/2", "/own/like", "/own/comment", "/own/comment/sent", "/own/share", "/own/hide", "/own/profile", "/post/3", "/post/3/like"]],
  [subject("socialPost"), ["/", "/own/like", "/post/1"]],
  [subject("banner", { files: [file("a.png"), file("b.png", "image/png", [300, 250])] }), ["/", "/ad/own/2", "/ad/1", "/more/1"]],
  [subject("profile"), ["/", "/more", "/link", "/follow", "/message", "/post/4"]],
  [subject("prototype", { files: [file("1.png"), file("2.png")] }), ["/", "/s/2", "/end"]],
  [subject("newsletter"), ["/", "/email", "/email/reply", "/email/sent", "/email/spam", "/email/deleted", "/email/link/3", "/email/unsubscribe/4", "/other/5"]],
  [subject("coldEmail"), ["/", "/email", "/email/reply"]],
  [subject("searchAd", { fields: { headlines: "Boots", descriptions: "Warm", finalUrl: "https://larkfield.example" } }), ["/", "/ad/own", "/ad/own/site/2", "/ad/3", "/ad/3/site/1", "/result/2", "/search?q=boots"]],
  [subject("page", { text: "Come in" }), ["/"]],
  [subject("deck"), ["/", "/s/2", "/all", "/end"]],
  [subject("proposal"), ["/", "/p/2", "/contents"]],
  [subject("onePager"), ["/", "/p/2"]],
  [subject("jobPost"), ["/", "/job/own", "/job/own/apply", "/job/own/save", "/job/own/company", "/job/3"]],
  [subject("pressRelease"), ["/", "/email", "/other/2"]],
];
const walked = (s: Subject, paths: string[]): Run => {
  const { site: _site, audit: _audit, ...rest } = base, first = completed(base)[0]!.steps[0]!;
  return { ...rest, setup: { ...setup(s), mode: "task", task: "Look around", goal: undefined }, visits: base.visits.map((v) => (v.steps.length ? { ...v, reachedAt: undefined, steps: paths.map((p, i) => ({ ...first, ...v.steps[i % v.steps.length]!, index: i, url: `${HOST}${p}`, pageTitle: i % 2 ? "Feed" : "" })) } : v)) } as Run;
};

describe("what a made-up page is called", () => {
  it("names every page of a feed", () => {
    expect(names(...PATHS[0]!)).toEqual(["The feed", "Opened its link", "Read the whole post", "Watched the video", "Watched it with sound", "Picture 2", "Liked it", "Opened the comments", "Commented on it", "Shared it", "Hid it", "Opened its profile", "Another post", "Another post"]);
  });
  it("names an article's, a profile's and a design's pages", () => {
    expect(names(...PATHS[2]!)).toEqual(["The article", "Clicked banner 2", "Another ad", "Another story"]);
    expect(names(subject("banner", { files: [file("a.png")] }), ["/ad/own/1"])).toEqual(["Clicked the banner"]);
    expect(names(...PATHS[3]!)).toEqual(["The profile", "Read the whole bio", "Opened its link", "Followed it", "Opened a message", "Post 4"]);
    expect(names(...PATHS[4]!)).toEqual(["Screen 1", "Screen 2", "After the last screen"]);
  });
  it("names an inbox's and a results page's pages", () => {
    expect(names(...PATHS[5]!)).toEqual(["The inbox", "The email", "Started a reply", "Sent a reply", "Reported it as spam", "Deleted it", "Opened a link in it", "Unsubscribed", "Another email"]);
    expect(names(...PATHS[7]!)).toEqual(["The results page", "Clicked the ad", "Clicked a link under the ad", "Another ad", "Another ad", "Another result", "Searched again"]);
  });
  it("names a deck's slides, a document's pages and a job site's", () => {
    expect(names(...PATHS[9]!)).toEqual(["Slide 1", "Slide 2", "The slide list", "After the last slide"]);
    expect(names(...PATHS[10]!)).toEqual(["Page 1", "Page 2", "The contents list"]);
    expect(names(...PATHS[12]!)).toEqual(["The job site", "Opened the post", "Started to apply", "Saved it", "Opened the company’s page", "Another job post"]);
    expect(names(subject("deck"), ["/s/x"])).toEqual(["Another page"]);
  });
  it("calls an uploaded page by its title, and never leaves an unknown address showing", () => {
    expect(names(subject("page"), ["/"])).toEqual(["Larkfield Boots"]);
    expect(names(subject("page", { title: " " }), ["/"])).toEqual(["The page"]);
    expect(names(subject("socialAd"), ["/what/is/this"])).toEqual(["Another page"]);
  });
  it("leaves real addresses alone: a website, and a design played from its link", () => {
    expect(scenePage(base.setup, "https://larkfield.example/own/like")).toBeNull();
    expect(scenePage({ ...base.setup, url: "https://proto.example/x", subject: subject("prototype", { link: "https://proto.example/x" }) }, "https://proto.example/s/2")).toBeNull();
  });
});

describe("reports of made-up pages", () => {
  const address = /climbos\.invalid|(?<![\w<])\/(?:own|ad|post|s|end|email|other|result|search|more|link|follow|message|job|p|all|contents)(?:\/|\b)(?!>)/;
  /** Only what a reader sees: no tags and no styles. */
  const seen = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/g, "").replace(/<[^>]*>/g, " ");
  it.each(PATHS)("shows no address of its own: $type", (s, paths) => {
    const run = walked(s, paths), two = { ...run, setup: { ...run.setup, subject: { ...s, title: "Other" } } };
    const f = { ...base.analysis!.findings[0]!, evidence: [{ visitor: completed(run)[0]!.id, step: paths.length - 1 }] };
    const texts = [reportHtml(run), slidesHtml(run), maps(run, () => undefined), maps(run, () => undefined, { still: true }), goal(run), versusHtml(run, two, "versions"), fixTask(run, f, "https://climbos.app/x"), fixPrompt(run, f), pageOf(run, f)];
    for (const t of texts) expect(seen(t)).not.toMatch(address);
    expect(fixTask(run, f, "x")).toContain(` (${pageOf(run, f)}): “`);
    expect(pageOf(run, f)).toBe(scenePage(run.setup, `${HOST}${paths.at(-1)}`));
  });
  it("counts one row for each kind of page, and keeps a map for each screen", () => {
    const run = walked(subject("socialPost"), ["/", "/post/1", "/post/2"]), html = reportHtml(run), rows = html.slice(html.indexOf("<div class=rf-pages>"), html.lastIndexOf("Mood at each point") + 9000);
    expect(rows.match(/<b>Another post<\/b>/g)).toHaveLength(1);
    const mail = pageMaps(walked(subject("newsletter"), ["/", "/other/1", "/other/2"]));
    expect(mail.filter((m) => m.title === "Another email").length).toBeGreaterThanOrEqual(2);
    expect(new Set(mail.map((m) => m.key)).size).toBe(mail.length);
  });
  it("says which link, email or result it was, by the words clicked or its number", () => {
    const told = (s: Subject, steps: [string, string, string?][]) => { const r = walked(s, steps.map(([p]) => p)), v = r.visits.find((x) => x.steps.length)!; v.steps = v.steps.map((x, i) => ({ ...x, act: { ...x.act, action: (steps[i]![2] ?? "click") as never, target: steps[i]![1] } })); return v.steps.map(pageTold(r.setup, v)); };
    expect(told(PATHS[5]![0], [["/", "Winter news"], ["/email", "Winter  checklist"], ["/email/link/3", "", "scroll_down"], ["/email/link/3", "Back"], ["/", "Rent is due"], ["/other/5", ""]])).toEqual(["The inbox", "The email", "Opened a link in it: “Winter checklist”", "Opened a link in it: “Winter checklist”", "The inbox", "Another email: “Rent is due”"]);
    expect(told(PATHS[7]![0], [["/", ""], ["/result/2", "", "back"], ["/ad/own", ""], ["/ad/own/site/2", ""], ["/ad/3/site/1", ""]])).toEqual(["The results page", "Another result, number 2", "Clicked the ad", "Clicked a link under the ad, number 2", "Another ad, number 3"]);
    // In a feed the words are enough, and a report's own names stay short.
    expect(told(PATHS[0]![0], [["/", "Bakery post"], ["/post/3", ""]])).toEqual(["The feed", "Another post"]);
  });
  it("titles what a made-up page shows as points, and leaves a page's and a website's words alone", () => {
    const post = reportHtml(walked(PATHS[1]![0], PATHS[1]![1])), mail = reportHtml(walked(...PATHS[5]!)), page = reportHtml(walked(subject("page", { text: "Come in" }), ["/"])), clicked = maps(walked(subject("page", { text: "Come in" }), ["/"]), () => undefined);
    for (const h of [post, mail]) { expect(h).toContain("Mood at each point"); expect(h).not.toContain("Mood on each page"); }
    expect(mail).toContain("What readers saw and clicked"); expect(mail).not.toContain("Where readers clicked");
    expect(clicked).toContain("Where readers clicked"); expect(page).not.toContain("Mood at each point");
    expect(reportHtml(base)).toContain("Where visitors clicked");
  });
  it("tells the report's writer the words too, so it can't quote an address", () => {
    const v = walked(...PATHS[0]!).visits.find((x) => x.steps.length)!;
    expect(transcript(v, undefined, undefined, undefined, undefined, pageTold(setup(PATHS[0]![0]), v))).toContain("[Liked it]");
    expect(transcript(v)).toContain("[/own/like]");
  });
});
