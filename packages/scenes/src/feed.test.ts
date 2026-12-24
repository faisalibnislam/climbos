import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BUTTONS, FEED, FEED_STYLES, feedActs, graphemes, POST_LIMITS, type Device, type FeedStyle, type Subject, type SubjectFile, type Visit } from "@climbos/engine";
import { feedBank, feedPosition, lendPhotos, namesBrand, REAL_BRANDS, scene, type Cue, type Scene, type SceneFile } from "./index.ts";
import { pictureOf } from "./feed-art.ts";
import { pictureSize } from "./picture.ts";
import { jpeg, png } from "./pictures.fixture.ts";
import BANK from "./feed-bank.json" with { type: "json" };

const TEXT = "Leaking tap? We fix it today. Book a visit in two minutes.";
const file = (name: string, mime = "image/png"): SubjectFile => ({ name, mime, asset: name }) as SubjectFile;
const pic = (name: string, w = 1080, h = 1080): SceneFile => ({ name, mime: "image/png", bytes: png(w, h) });
const ad = (fields: Record<string, string> = {}, over: Partial<Subject> = {}): Subject => ({
  type: "socialAd", title: "Larkfield spring ad", text: TEXT, files: [file("a.png")],
  fields: { feed: "photo", name: "Larkfield Plumbing", handle: "larkfield", headline: "Fixed today", button: "Book now", finalUrl: "https://www.larkfield.example/book?x=1", seed: "one", ...fields }, ...over,
});
const post = (fields: Record<string, string> = {}, over: Partial<Subject> = {}): Subject => ad({ headline: "", button: "", finalUrl: "", ...fields }, { type: "socialPost", ...over });
const ONE = [pic("a.png")];
const draw = (subject = ad(), files = ONE, device: Device = "desktop", reader = 0): Scene => scene(subject, files, device, undefined, { headlines: [], descriptions: [], sitelinks: [], position: 1, turn: reader });

const CLIP = file("clip.mp4", "video/mp4");
const frame = (at: number): SceneFile => ({ name: `frame-${at}.jpg`, mime: "image/jpeg", bytes: jpeg(540, 960), from: "clip.mp4", at });
const FRAMES = [6, 0, 2, 1, 3].map(frame);
const film = (fields: Record<string, string> = {}, type: Subject["type"] = "socialAd") => ad({ seconds: "7.4", ...fields }, { files: [CLIP], type });
const speech = (cues: Cue[]): SceneFile => ({ name: "speech.json", mime: "application/json", from: "clip.mp4", bytes: new TextEncoder().encode(JSON.stringify(cues)) });

const page = (s: Scene, path: string) => {
  if (path === "/") return s.html;
  const f = s.files.get(path);
  if (!f) throw new Error(`no page at ${path}`);
  expect(f.mime).toBe("text/html");
  return new TextDecoder().decode(f.bytes);
};
const pages = (s: Scene) => ["/", ...[...s.files].filter(([, f]) => f.mime === "text/html").map(([k]) => k)];
const posts = (html: string) => [...html.matchAll(/<article class="post[^"]*">.*?<\/article>/gs)].map((m) => m[0]);
const isOwn = (p: string) => /^<article class="post[^"]* own">/.test(p);
const own = (html: string) => posts(html).find(isOwn)!;
const place = (s: Scene) => posts(s.html).findIndex(isOwn) + 1;
const hrefs = (html: string) => [...html.matchAll(/ (?:href|action)="([^"]*)"/g)].map((m) => m[1]!);
const srcs = (html: string) => [...html.matchAll(/ src="([^"]*)"/g)].map((m) => m[1]!);
const figures = (html: string) => [...html.matchAll(/<figure.*?<\/figure>/gs)].map((m) => m[0]);
const seen = (html: string) => html.replace(/<style>.*?<\/style>/gs, "").replace(/<[^>]*>/g, "");
const DEVICES = ["desktop", "phone"] as const;
/** A post without its words, pictures and addresses: only what it is built of. */
const shape = (p: string) => p.replace(/ own"/, `"`).replace(/ (?:href|src|alt)="[^"]*"/g, "").replace(/<a class="more">[^<]*<\/a>/g, "").replace(/>[^<]+</g, ">.<");

describe("the feed", () => {
  it("shows 9 posts in every style, one of them the tested one and never the first", () => {
    for (const feed of FEED_STYLES) for (const device of DEVICES) for (const seed of ["one", "two", "three", "four"]) {
      const s = draw(ad({ feed, seed }), ONE, device);
      expect(posts(s.html)).toHaveLength(9);
      expect(posts(s.html).filter(isOwn)).toHaveLength(1);
      expect(place(s)).toBe(feedPosition(seed));
      expect([s.read, s.message]).toEqual(["/", ".own"]);
      expect(seen(s.html)).toMatch(/Feed/);
      expect(draw(ad({ feed, seed }), ONE, device).html).toBe(s.html);
    }
  });
  it("gives every place to as many people, and moves nothing but the order", () => {
    for (const seed of ["one", "two", "x"]) {
      const at = Array.from({ length: 30 }, (_, i) => feedPosition(seed, i));
      for (const p of [2, 3, 4]) expect(at.filter((x) => x === p)).toHaveLength(10);
      for (let i = 0; i < 30; i += 3) expect(new Set(at.slice(i, i + 3)).size).toBe(3);
      // Everyone on one kind of device (every second or third person) still meets every place.
      for (const step of [2, 3]) expect(new Set(at.filter((_, i) => i % step === 0)).size).toBe(3);
    }
    const all = [0, 1, 2].map((i) => draw(ad(), ONE, "desktop", i));
    expect(new Set(all.map(place)).size).toBe(3);
    for (const s of all) expect(posts(s.html).map((p) => p.replace(/<span class="when">[^<]*<\/span>/, "")).sort()).toEqual(posts(all[0]!.html).map((p) => p.replace(/<span class="when">[^<]*<\/span>/, "")).sort());
  });
  it("marks an ad as sponsored, with a way through, and a post with neither", () => {
    const a = own(draw().html), p = own(draw(post()).html);
    expect(a).toContain(`<span class="when">Sponsored</span>`);
    expect(a).toMatch(/<a class="go" href="\/ad\/own"/);
    for (const words of ["Fixed today", "larkfield.example", "Book now"]) expect(seen(a)).toContain(words);
    expect(p).not.toMatch(/Sponsored|\/ad\/own|class="go"/);
    expect(seen(draw(post({ headline: "Fixed today", button: "Book now" })).html)).not.toContain("Fixed today");
  });
  it("never lets the word Sponsored give the tested ad away: two other businesses have it, never next to it", () => {
    for (const feed of FEED_STYLES) for (const make of [ad, post]) for (const reader of [0, 1, 2]) {
      const all = posts(draw(make({ feed }), ONE, "phone", reader).html), marked = all.flatMap((p, i) => (p.includes(">Sponsored<") ? [i] : []));
      expect(marked.filter((i) => !isOwn(all[i]!))).toHaveLength(2);
      expect(all[0]).not.toContain(">Sponsored<");
      const mine = all.findIndex(isOwn);
      for (const i of marked) if (i !== mine) expect(Math.abs(i - mine)).toBeGreaterThan(1);
    }
  });
  it("draws the other ads of the same parts as the tested one, whatever it has", () => {
    const three = ["a.png", "b.png", "c.png"], captions = "One line\nAnother line\nA third line";
    const cases: [Subject, SceneFile[]][] = [[ad(), ONE], [ad({ headline: "" }), ONE], [ad({ button: "" }), ONE], [ad({ handle: "" }), ONE], [ad({}, { files: three.map((n) => file(n)) }), three.map((n) => pic(n))], [film(), FRAMES], [film({ captions }), FRAMES]];
    for (const feed of FEED_STYLES) for (const [subject, files] of cases) {
      const html = draw({ ...subject, fields: { ...subject.fields, feed } }, files, "phone").html, ads = posts(html).filter((p) => p.includes(">Sponsored<"));
      expect(ads).toHaveLength(3);
      expect(new Set(ads.map(shape)).size, `${feed} ${JSON.stringify(subject.fields)}`).toBe(1);
    }
    expect(draw().html.match(/<style>.*<\/style>/s)![0]).not.toContain("own");
  });
  it("draws the other ads' pictures in the tested one's shape, so size doesn't single it out", () => {
    for (const [w, h] of [[1080, 1350], [1200, 628]] as const) {
      const s = draw(ad(), [pic("a.png", w, h)]), size = /width="(\d+)" height="(\d+)"/.exec(new TextDecoder().decode(s.files.get("/f/b/7-0.svg")!.bytes))!;
      expect(Number(size[1]) / Number(size[2])).toBeCloseTo(w / h, 2);
    }
  });
  it("gives some ordinary posts the tested post's kind of media too, or none when it has none", () => {
    for (const feed of FEED_STYLES) {
      const plain = (html: string) => posts(html).filter((p) => !isOwn(p) && !p.includes(">Sponsored<"));
      expect(plain(draw(post({ feed })).html).filter((p) => p.includes("<img")).length).toBeGreaterThanOrEqual(2);
      expect(plain(draw(film({ feed }, "socialPost"), FRAMES).html).filter((p) => p.includes(`class="play"`)).length).toBeGreaterThanOrEqual(2);
      expect(plain(draw(post({ feed }, { files: [] }), []).html).filter((p) => !p.includes("<img")).length).toBeGreaterThanOrEqual(2);
    }
  });
  it("shows a handle on every post or on none, and no made-up numbers of likes", () => {
    expect(draw().html.match(/class="handle"/g)).toHaveLength(9);
    expect(own(draw().html)).toContain("@larkfield");
    expect(own(draw(ad({ handle: "@larkfield" })).html)).not.toContain("@@");
    expect(draw(ad({ handle: "" })).html).not.toContain(`class="handle"`);
    expect(seen(draw().html)).not.toMatch(/\d+ (?:likes|comments|followers)/i);
  });
  it("links only to its own pages, and every one of them exists and leads back", () => {
    for (const feed of FEED_STYLES) for (const [subject, files] of [[ad({ feed }), ONE], [film({ feed }), FRAMES], [post({ feed }), ONE], [ad({ feed }, { files: [file("a.png"), file("b.png")] }), [pic("a.png"), pic("b.png")]]] as [Subject, SceneFile[]][]) {
      const s = draw(subject, files, "phone");
      for (const h of hrefs(s.html)) expect(h).toMatch(/^\/(?:own\/|ad\/own$|post\/[1-8](?:\/|$))/);
      for (const p of pages(s)) {
        for (const h of hrefs(page(s, p))) expect(h === "/" || s.files.has(h), `${p} -> ${h}`).toBe(true);
        for (const src of srcs(page(s, p))) expect(s.files.has(src), src).toBe(true);
        if (p !== "/") expect(page(s, p)).toMatch(/<a [^>]*href="\/"[^>]*>Back to the feed<\/a>/);
      }
    }
  });
  it("puts every act the engine counts one tap from the feed", () => {
    const long = `${TEXT} `.repeat(6), acts = (s: Scene, path: string) => feedActs({ steps: ["/", path].map((p) => ({ url: `https://scene.climbos.invalid${p}`, act: { action: "click" } })) } as unknown as Visit);
    for (const feed of ["photo", "work", "video"]) {
      const s = draw(ad({ feed, seconds: "7.4" }, { text: long, files: [CLIP] }), FRAMES), mine = hrefs(own(s.html));
      expect(mine).toEqual(expect.arrayContaining([FEED.go, FEED.more, FEED.watch, FEED.sound, FEED.like, FEED.comment, FEED.share, FEED.hide, FEED.profile]));
      for (const [path, key] of [[FEED.go, "clicked"], [FEED.more, "more"], [FEED.watch, "watched"], [FEED.sound, "sound"], [FEED.like, "liked"], [FEED.sent, "commented"], [FEED.share, "shared"], [FEED.hide, "hid"], [FEED.profile, "profile"]] as const) {
        expect(s.files.has(path)).toBe(true);
        expect(acts(s, path)[key], path).toBe(true);
      }
      expect(acts(s, `${FEED.other}3`).others).toBe(1);
    }
    const two = draw(ad({}, { files: [file("a.png"), file("b.png")] }), [pic("a.png"), pic("b.png")]);
    expect(hrefs(own(two.html))).toContain(`${FEED.slide}2`);
    expect(acts(two, `${FEED.slide}2`).slides).toBe(1);
  });
  it("answers a tap on a made-up post as it answers one on the tested post, and counts none of it for that one", () => {
    const two = [file("a.png"), file("b.png")];
    for (const feed of FEED_STYLES) for (const [subject, files] of [[ad({ feed }), ONE], [ad({ feed }, { files: two }), [pic("a.png"), pic("b.png")]], [film({ feed, speech: "We come today" }), FRAMES]] as [Subject, SceneFile[]][]) {
      const s = draw(subject, files, "phone"), rivals = posts(s.html).filter((p) => !isOwn(p) && p.includes(">Sponsored<"));
      const kinds = (p: string) => hrefs(p).map((h) => h.replace(/^\/post\/\d+$/, "/own/more").replace(/^\/post\/\d+\/go$/, "/ad/own").replace(/^\/post\/\d+/, "/own").replace("/own/sound", FEED.sound)).filter((h) => h !== "/own/more");
      for (const p of rivals) {
        expect(kinds(p)).toEqual(kinds(own(s.html)));
        const at = /\/post\/\d/.exec(p)![0];
        for (const act of ["like", "share", "hide", "comment/sent"]) expect(page(s, `${at}/${act}`)).toBe(page(s, `/own/${act}`));
        expect(page(s, `${at}/comment`).replaceAll(at, "/own")).toBe(page(s, FEED.comment));
        expect(seen(page(s, `${at}/go`))).toMatch(/This opens [a-z]+\.(?:com|co|net)\. In this study it goes no further\./);
      }
      for (const p of posts(s.html).filter((x) => !isOwn(x))) for (const h of hrefs(p)) {
        const did = feedActs({ steps: [h, `${h}/x`].map((u) => ({ url: `https://scene.climbos.invalid${u}`, act: { action: "type", text: "hi" }, stoppedAt: "Post" })) } as unknown as Visit);
        expect(did, h).toEqual({ stopped: false, stoppedAt: null, more: false, watched: false, sound: false, slides: 0, liked: false, commented: false, comment: null, shared: false, hid: false, profile: false, clicked: false, others: 1 });
      }
    }
    const sound = page(draw(film(), FRAMES), "/post/7/sound");
    expect(figures(sound)).toHaveLength(5);
    expect(sound).toContain("What is said");
  });
  it("puts other posts beside the tested one from person to person, and the same ones for a visit started again", () => {
    for (const feed of FEED_STYLES) {
      const html = Array.from({ length: 18 }, (_, i) => draw(ad({ feed }), ONE, "phone", i).html), next = (h: string, by: number) => { const all = posts(h); return /\/post\/\d/.exec(all[all.findIndex(isOwn) + by]!)![0]; };
      for (const by of [-1, 1]) {
        const beside = html.map((h) => next(h, by)), most = Math.max(...beside.map((b) => beside.filter((x) => x === b).length));
        expect(new Set(beside).size).toBe(6);
        expect(most).toBeLessThanOrEqual(5);
      }
      for (const h of html) expect(posts(h).filter((p) => !isOwn(p) && p.includes(">Sponsored<"))).toHaveLength(2);
      expect(draw(ad({ feed }), ONE, "phone", 7).html).toBe(html[7]);
    }
  });
  it("says what each act did, and that it goes no further", () => {
    const s = draw();
    for (const [path, words] of [
      [FEED.like, "You liked this."], [FEED.share, "You shared this."], [FEED.hide, "You won’t see this again."], [FEED.sent, "Your comment was posted."],
      [FEED.profile, "This opens Larkfield Plumbing’s profile. In this study it goes no further."], [FEED.go, "This opens larkfield.example. In this study it goes no further."],
    ] as const) expect(seen(page(s, path))).toContain(words);
    const form = page(s, FEED.comment);
    expect(form).toContain(`<form class="post write" action="/own/comment/sent" method="get">`);
    expect(form).toMatch(/<textarea [^>]*maxlength="280"/);
    expect(form).toMatch(/<button[^>]*>Post<\/button>/);
    expect(posts(page(s, "/post/3"))).toHaveLength(1);
  });
  it("turns an address in the text into a way through, and nothing else", () => {
    const go = (text: string) => [...own(draw(post({ feed: "work" }, { text })).html).matchAll(/<a href="\/ad\/own" dir="auto">([^<]*)<\/a>/g)].map((m) => m[1]);
    expect(go("See larkfield.example/spring, or https://www.larkfield.example/a?b=1&c=2.")).toEqual(["larkfield.example/spring", "https://www.larkfield.example/a?b=1&amp;c=2"]);
    expect(go("Done.Then we left. e.g. 3.5 hours, or me@larkfield.example")).toEqual([]);
    expect(seen(page(draw(post({}, { text: "See larkfield.example/spring" })), FEED.go))).toContain("This opens larkfield.example.");
  });
  it("names no real network, loads nothing from outside and says nothing of a test", () => {
    for (const feed of FEED_STYLES) for (const device of DEVICES) {
      const s = draw(film({ feed }), FRAMES, device);
      for (const p of pages(s)) {
        const html = page(s, p);
        expect(html).not.toMatch(/\b(?:instagram|facebook|tiktok|linkedin|twitter|threads|snapchat|pinterest|reels?|tweets?)\b/i);
        expect(html).not.toMatch(/<(?:script|link|iframe|object|video)\b|@import|url\(|https?:/i);
        expect(html).not.toMatch(/Larkfield spring ad|clip\.mp4/);
        for (const m of html.matchAll(/border-radius:(\d+)px/g)) expect(Number(m[1])).toBeLessThanOrEqual(12);
      }
      for (const [path, f] of s.files) if (f.mime === "image/svg+xml") { expect(path).toMatch(/^\/f\/b\//); expect(new TextDecoder().decode(f.bytes).replace("http://www.w3.org/2000/svg", "").replace(/ href="data:image\/jpeg;base64,[\w+/=]*"/, "")).not.toMatch(/<script|href|https?:|url\(| on\w+=/); }
    }
  });
});

describe("text that misbehaves", () => {
  const BAD = `"><img src=x onerror=alert(1)>`, SCRIPT = "<script>alert(1)</script>";
  it("shows markup in every field and file name as typed and runs none of it", () => {
    for (const feed of FEED_STYLES) for (const files of [[file(BAD)], [{ ...CLIP, name: BAD }]]) {
      const isFilm = files[0]!.mime === "video/mp4";
      const given = isFilm ? FRAMES.map((f) => ({ ...f, from: BAD })) : [pic(BAD), pic(`2${BAD}`)];
      const subject = ad({ feed, name: BAD, handle: BAD, headline: SCRIPT, button: BAD, finalUrl: `https://x.example/${BAD}`, captions: `${BAD}\n</style>${SCRIPT}`, speech: SCRIPT, seconds: "7", seed: BAD }, { title: SCRIPT, text: `${SCRIPT} ${BAD} www.x.example/${BAD} ${"and on ".repeat(50)}`, files: isFilm ? files : [...files, file(`2${BAD}`)] });
      const s = draw(subject, given, "phone");
      for (const p of pages(s)) {
        const html = page(s, p);
        expect(html).not.toMatch(/<script/i);
        expect(html).not.toMatch(/<img src=x/i);
        expect(html.replace(/"[^"]*"/g, `""`)).not.toMatch(/<[^>]*onerror\s*=/i);
        expect(html.match(/<\/style>/g)).toHaveLength(1);
        for (const src of srcs(html)) expect(s.files.has(src)).toBe(true);
      }
      expect(page(s, FEED.more)).toContain("&lt;script&gt;alert(1)&lt;/script&gt; &quot;&gt;&lt;img src=x onerror=alert(1)&gt;");
    }
  });
  it("cuts long text where the feed cuts it, never inside an emoji, and keeps all of it one tap away", () => {
    const text = "🎉 שלום לכולם 👩‍👩‍👧 hello ".repeat(140).slice(0, 3000).trim();
    for (const feed of FEED_STYLES) {
      const s = draw(ad({ feed }, { text }), ONE, "phone"), said = /<p class="text" dir="auto">(.*?)…<\/p>/s.exec(own(s.html))![1]!;
      expect(graphemes(said)).toBeLessThanOrEqual(POST_LIMITS[feed].cut);
      expect(graphemes(said)).toBeGreaterThan(POST_LIMITS[feed].cut - 3);
      expect(text.startsWith(said)).toBe(true);
      expect(own(s.html)).toContain(`<a class="more" href="/own/more">more</a>`);
      expect(page(s, FEED.more)).toContain(text);
    }
    expect(draw().html).not.toContain(`href="/own/more"`);
  });
  it("cuts text made of empty lines too, so a post can't push the feed away", () => {
    const s = draw(ad({}, { text: "a\n".repeat(60) }));
    expect(own(s.html)).toContain(`href="/own/more"`);
    expect(/<p class="text" dir="auto">(.*?)<\/p>/s.exec(own(s.html))![1]!.split("\n").length).toBeLessThanOrEqual(8);
  });
  it("never scrolls a phone sideways, and clips every post", () => {
    for (const feed of FEED_STYLES) {
      const html = draw(ad({ feed, name: "W".repeat(400) }), ONE, "phone").html;
      expect(html).toMatch(/\.text\{[^}]*overflow-wrap:anywhere/);
      expect(/\.post\{([^}]*)\}/.exec(html)![1]).toMatch(/overflow:hidden.*contain:paint/);
      for (const m of html.matchAll(/(?:^|[;{\s])(?:min-)?width:(\d+)px/g)) expect(Number(m[1])).toBeLessThanOrEqual(390);
    }
  });
  it("survives half an emoji, control characters and no words at all", () => {
    for (const over of [{ text: "half \ud83c \u0000\u0007" }, { text: undefined }] as Partial<Subject>[]) expect(() => draw(ad({ name: "\ud83c", handle: "", headline: "", button: "" }, over))).not.toThrow();
    const s = draw(ad({ name: "", headline: "", button: "", finalUrl: "" }, { text: "" }), []);
    expect(own(s.html)).toContain(`href="/ad/own"`);
    expect(page(s, FEED.go)).toContain("This opens the advertiser’s website.");
  });
});

describe("pictures", () => {
  it("shows one as it is and several one at a time", () => {
    const one = draw();
    expect(srcs(own(one.html))).toEqual(["/f/i/1"]);
    expect(one.files.get("/f/i/1")!.name).toBe("a.png");
    expect([...one.files.keys()].some((k) => k.startsWith(FEED.slide))).toBe(false);
    const names = ["a.png", "b.png", "c.png"], s = draw(ad({}, { files: names.map((n) => file(n)) }), names.map((n) => pic(n)));
    expect(srcs(own(s.html))).toEqual(["/f/i/1"]);
    expect(seen(own(s.html))).toContain("1 / 3");
    const two = page(s, `${FEED.slide}2`), last = page(s, `${FEED.slide}3`);
    expect(srcs(two)).toEqual(["/f/i/2"]);
    expect(two).toMatch(/href="\/"[^>]*>Back</);
    expect(two).toMatch(/href="\/own\/slide\/3"[^>]*>Next</);
    expect(last).toMatch(/href="\/own\/slide\/2"[^>]*>Back</);
    expect(last).not.toContain(">Next<");
    expect(s.files.has(`${FEED.slide}1`)).toBe(false);
  });
  it("never serves a file that isn't the picture it says it is", () => {
    const svg: SceneFile = { name: "a.png", mime: "image/png", bytes: new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>") };
    for (const files of [[svg], [pic("a.png", 30_000, 10)], [], [{ ...pic("a.png"), late: true }]]) {
      const s = draw(ad(), files);
      expect(own(s.html)).toContain("Picture not shown");
      expect(s.files.has("/f/i/1")).toBe(false);
      for (const f of files) expect([...s.files.values()]).not.toContain(f);
    }
  });
});

describe("video", () => {
  const SALE = "1\n00:00:00,000 --> 00:00:02,000\nSale ends Friday\n";
  it("shows the first frame, then the first seconds with their captions", () => {
    for (const feed of FEED_STYLES) {
      const mine = own(draw(film({ feed, captions: SALE }), FRAMES).html);
      expect(mine).toContain(`class="play"`);
      expect(seen(mine)).toContain("0:07");
      expect(seen(mine)).toContain("As it plays, sound off");
      expect(srcs(mine)).toEqual(["/f/v/0.jpg", "/f/v/1.jpg", "/f/v/2.jpg", "/f/v/3.jpg"]);
      const row = figures(mine);
      expect(row).toHaveLength(3);
      expect(row[0]).toContain("Sale ends Friday");
      expect(row[2]).not.toContain("Sale ends Friday");
      expect(mine).toMatch(/href="\/own\/watch"[^>]*>Keep watching</);
    }
  });
  it("shows every frame in order when watched on, each with its time and caption", () => {
    const html = page(draw(film({ captions: SALE }), FRAMES), FEED.watch), all = figures(html);
    expect(srcs(html)).toEqual([0, 1, 2, 3, 6].map((n) => `/f/v/${n}.jpg`));
    expect(all).toHaveLength(5);
    expect(seen(all[4]!)).toContain("0:06");
    expect(all.map((f) => f.includes("Sale ends Friday"))).toEqual([true, true, false, false, false]);
    expect(html).toMatch(/href="\/own\/watch\/sound"[^>]*>Turn sound on</);
  });
  it("says what is said once the sound is on: what was typed, else what was heard, else that nothing is", () => {
    const sound = (fields: Record<string, string>, files: SceneFile[]) => page(draw(film(fields), files), FEED.sound), heard = speech([{ from: 0, to: 3, text: "Hello from the van" }]);
    expect(sound({ speech: "We come today" }, [...FRAMES, heard])).toContain("We come today");
    expect(sound({ speech: "We come today" }, [...FRAMES, heard])).not.toContain("Hello from the van");
    expect(sound({}, [...FRAMES, heard])).toContain("Hello from the van");
    expect(sound({}, FRAMES)).toContain("You can’t make out any words.");
    expect(figures(sound({}, FRAMES))).toHaveLength(5);
    // Nothing in the feed gives away what is said before the sound is on.
    expect(draw(film({ speech: "We come today" }), FRAMES).html).not.toContain("We come today");
  });
  it("keeps long captions short in the feed, and whole once watched", () => {
    const long = "word ".repeat(30).trim(), s = draw(film({ captions: long }), FRAMES);
    expect(/\.cap,\.stills p\{([^}]*)\}/.exec(s.html)![1]).toContain("-webkit-line-clamp:2");
    expect(page(s, FEED.watch)).toContain(long);
  });
  it("says so when it can't be played, or when time ran out for a part", () => {
    for (const files of [[], [{ ...frame(0), bytes: new Uint8Array([1, 2, 3]) }]]) {
      const s = draw(film(), files);
      expect(own(s.html)).toContain("This video couldn’t be played.");
      expect(page(s, FEED.watch)).toContain("This video couldn’t be played.");
      for (const f of files) expect([...s.files.values()]).not.toContain(f);
    }
    const end = draw(film(), [...FRAMES, { name: "frame-late.jpg", mime: "image/jpeg", bytes: new Uint8Array(0), from: "clip.mp4", late: true }]);
    expect(figures(page(end, FEED.watch)).at(-1)).toContain("This part took too long to draw.");
    const middle = draw(film(), [frame(0), { ...frame(1), bytes: new Uint8Array(0), late: true }, frame(2)]);
    expect(figures(page(middle, FEED.watch))[1]).toContain("This part took too long to draw.");
  });
  it("shows the pictures when the video beside them can't be played", () => {
    expect(srcs(own(draw(ad({}, { files: [CLIP, file("a.png")] })).html))).toEqual(["/f/i/1"]);
  });
  it("copes with a clip of one frame and no known length", () => {
    const s = draw(film({ seconds: "", captions: "Hello\nthere" }), [frame(0)]);
    expect(seen(own(s.html))).not.toContain("As it plays");
    expect(seen(own(s.html))).toContain("Hello");
  });
  it("fills the screen with one post at a time in a short-video feed", () => {
    const html = draw(film({ feed: "video" }), FRAMES, "phone").html;
    expect(html.match(/class="stage"/g)).toHaveLength(9);
    expect(/\.stage\{([^}]*)\}/.exec(html)![1]).toMatch(/height:100vh/);
    expect(html).toMatch(/object-fit:cover/);
    // The words stop where the four links start.
    expect(/\.over\{([^}]*)\}/.exec(html)![1]).toMatch(/right:100px.*overflow:hidden/);
    expect(/\.stage \.acts\{([^}]*)\}/.exec(html)![1]).toMatch(/width:100px/);
    // At 150% a phone is 260 wide, and the name and words still need their room.
    expect(html).toMatch(/@media\(max-width:320px\)\{\.stage\{min-height:\d+px\}/);
    expect(draw().html).not.toContain(`class="stage"`);
  });
});

describe("the made-up posts", () => {
  const mine = { name: "Larkfield", host: "larkfield.example" };
  it("are 6 ordinary posts and 2 sponsored ones, from different posters, the same every time", () => {
    for (const style of FEED_STYLES) for (let i = 0; i < 20; i++) {
      const all = feedBank(style, `s${i}`, mine);
      expect(all).toHaveLength(8);
      expect(all.map((f) => !!f.ad)).toEqual([false, false, false, false, false, false, true, true]);
      expect(new Set(all.map((f) => f.name)).size).toBe(8);
      expect(new Set(all.map((f) => f.draw)).size).toBeGreaterThanOrEqual(6);
      expect(feedBank(style, `s${i}`, mine)).toEqual(all);
    }
  });
  it("differ from seed to seed", () => {
    for (const style of FEED_STYLES) expect(new Set(Array.from({ length: 20 }, (_, i) => feedBank(style, `s${i}`, mine)[0]!.name)).size).toBeGreaterThanOrEqual(6);
  });
  it("never include the tested account, by name or by website", () => {
    for (const style of FEED_STYLES) {
      const rival = BANK[style].find((f) => f.ad)! as { name: string; ad: { host: string } }, person = BANK[style][0]!;
      for (let i = 0; i < 40; i++) {
        expect(feedBank(style, `s${i}`, { name: rival.name.toUpperCase(), host: "" }).map((f) => f.name)).not.toContain(rival.name);
        expect(feedBank(style, `s${i}`, { name: "", host: `shop.${rival.ad.host}` }).map((f) => f.name)).not.toContain(rival.name);
        expect(feedBank(style, `s${i}`, { name: person.name, host: "" }).map((f) => f.name)).not.toContain(person.name);
      }
    }
  });
  it("are 24 to a style, with nobody real, no network, gender or income in them", () => {
    for (const style of FEED_STYLES) {
      const all = BANK[style] as { name: string; handle: string; text: string; card?: unknown; ad?: { headline: string; button: string; host: string } }[];
      expect(all).toHaveLength(24);
      expect(new Set(all.map((f) => f.name)).size).toBe(24);
      expect(all.filter((f) => f.ad)).toHaveLength(6);
      expect(all.filter((f) => f.card)).toHaveLength(6);
      for (const f of all) {
        expect(f.handle).toMatch(/^[a-z0-9._]{1,30}$/);
        expect(graphemes(f.text)).toBeLessThanOrEqual(POST_LIMITS[style as FeedStyle].most);
        if (!f.ad) continue;
        expect(BUTTONS).toContain(f.ad.button);
        expect(graphemes(f.ad.headline)).toBeLessThanOrEqual(POST_LIMITS[style as FeedStyle].headline);
      }
    }
    const all = JSON.stringify(BANK);
    for (const b of REAL_BRANDS) expect(all).not.toMatch(new RegExp(`\\b${b}\\b`, "i"));
    expect(namesBrand(all, "")).toBe(false);
    expect(all).not.toMatch(/\b(?:instagram|facebook|tiktok|linkedin|twitter|threads|snapchat|pinterest|reels?|tweets?|x\.com)\b/i);
    expect(all).not.toMatch(/\b(he|she|his|her|hers|him|himself|herself|man|woman|men|women|mum|dad|mother|father|wife|husband|girl|boy|guys|lady|ladies|male|female|gender|income|salary|wage|wages|payroll|rich|poor)\b/i);
  });
});

describe("the photographs", () => {
  const folder = new URL("../photos/", import.meta.url), names = readdirSync(folder).map((f) => f.replace(/\.jpg$/, "")), read = (name: string) => new Uint8Array(readFileSync(new URL(`${name}.jpg`, folder)));
  it("gives every made-up post one of its own within its feed, and leaves none unused", () => {
    const all = Object.values(BANK).map((posts) => posts.map((p) => p.photo));
    for (const style of all) { expect(new Set(style).size).toBe(style.length); expect(style.filter((p) => !names.includes(p))).toEqual([]); }
    expect(names.filter((n) => !all.flat().includes(n))).toEqual([]);
    for (const n of names) expect(pictureSize(read(n), "image/jpeg"), n).toMatchObject({ width: 800, height: 800 });
  });
  it("shows the photograph once lent, in the same shape as the drawing, and closer in for a post's next pictures", () => {
    const text = (nth = 0, photo = "mug") => new TextDecoder().decode(pictureOf({ draw: "mug", tone: 0, photo }, 1.91, 0, nth).bytes), drawing = text();
    lendPhotos((n) => (n === "mug" ? read(n) : null));
    try {
      expect(text()).toContain(`href="data:image/jpeg;base64,${Buffer.from(read("mug")).toString("base64")}"`);
      expect(text().slice(0, 200)).toBe(drawing.slice(0, text().indexOf(">") + 1) + text().slice(text().indexOf(">") + 1, 200));
      expect(new Set([0, 1, 2, 3].map((n) => text(n).split(">")[0])).size).toBe(4);
      expect(text(0, "none-such")).toBe(drawing);
    } finally { lendPhotos(() => null); }
    expect(text()).toBe(drawing);
  });
});
