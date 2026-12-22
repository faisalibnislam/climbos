import { describe, expect, it } from "vitest";
import { adShown, ARTICLE, bannerActs, bannersShown, hostOf, missingScreen, PROFILE, SCREENS, type Device, type Persona, type Setup, type Subject, type Visit } from "@climbos/engine";
import { namesBrand, scene, type Scene, type SceneFile } from "./index.ts";
import { jpeg, png } from "./pictures.fixture.ts";
import BANK from "./article-bank.json" with { type: "json" };

const EVIL = "<img src=x onerror=alert(1)>";
const SVG = new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="250"><script>alert(1)</script></svg>`);
type Pic = [w: number, h: number] | "svg";
const bytes = (p: Pic) => (p === "svg" ? SVG : png(...p));
const loaded = (pics: Pic[]): SceneFile[] => pics.map((p, i) => ({ name: `p${i + 1}.png`, mime: "image/png", bytes: bytes(p) }));
const subject = (type: Subject["type"], pics: Pic[], over: Partial<Subject> = {}): Subject => ({
  type, title: "Spring offer", fields: {}, files: pics.map((_, i) => ({ asset: `a${i}`, name: `p${i + 1}.png`, mime: "image/png", bytes: 100 }) as unknown as Subject["files"][number]), ...over,
});
const page = (s: Scene, path: string) => {
  if (path === "/") return s.html;
  const f = s.files.get(path);
  if (!f) throw new Error(`no page at ${path}`);
  expect(f.mime).toBe("text/html");
  return new TextDecoder().decode(f.bytes);
};
const pages = (s: Scene) => ["/", ...[...s.files].filter(([, f]) => f.mime === "text/html").map(([p]) => p)];
const hrefs = (html: string) => [...html.matchAll(/ href="([^"]*)"/g)].map((m) => m[1]!);
const srcs = (html: string) => [...html.matchAll(/ src="([^"]*)"/g)].map((m) => m[1]!);
/** Every page is whole and quiet: no script, no handler, nothing from outside, no square corner past 12px, and every link and picture leads somewhere in the scene. */
const sound = (s: Scene) => {
  for (const p of pages(s)) {
    const html = page(s, p);
    expect(html).not.toMatch(/<script|<iframe|<form|<[^>]*\son\w+=|javascript:|title="/i);
    expect(html).not.toMatch(/https?:|\/\/[a-z]|@import|url\(/i);
    for (const [, r] of html.matchAll(/border-radius:([^;}]+)/g)) expect(parseFloat(r!), r).toBeLessThanOrEqual(12);
    for (const h of [...hrefs(html), ...srcs(html)]) expect(h === "/" || s.files.has(h), `${p} -> ${h}`).toBe(true);
  }
};
const everyone = Array.from({ length: 24 }, (_, i) => ({ id: `V${i + 1}`, device: i % 2 ? "phone" : "desktop" }) as Persona);
const visitOf = (...paths: string[]) => ({ steps: paths.map((p) => ({ url: `https://scene.climbos.invalid${p}` })) }) as unknown as Visit;

describe("the article", () => {
  const banner = (pics: Pic[], fields: Record<string, string> = {}, over: Partial<Subject> = {}) => subject("banner", pics, { fields: { finalUrl: "https://www.larkfield.example/spring?x=1", seed: "one", sizes: pics.map((p) => (p === "svg" ? "-" : p.join("x"))).join(","), ...fields }, ...over });
  const draw = (pics: Pic[], device: Device = "desktop", turn = 0, fields: Record<string, string> = {}, over: Partial<Subject> = {}) =>
    scene(banner(pics, fields, over), loaded(pics), device, undefined, { headlines: [], descriptions: [], sitelinks: [], position: 1, turn });
  /** Each ad place on the page: its name, whether the ad is the tested one, the ad's size and its link. */
  const places = (html: string) => [...html.matchAll(/<aside class="ad" data-at="([^"]+)"><small>Advertisement<\/small><a( class="own")? href="([^"]+)"><img decoding="sync" src="[^"]+" alt="" width="(\d+)" height="(\d+)"><span class="heard">Banner (\d+) × (\d+)<\/span><\/a><\/aside>/g)]
    .map(([, at, own, href, w, h, w2, h2]) => { expect([w2, h2]).toEqual([w, h]); return { at: at!, own: !!own, href: href!, size: `${w}x${h}` }; });
  const mine = (html: string) => places(html).filter((p) => p.own);

  it("shows each banner where its size fits, on the device it fits", () => {
    const set: Pic[] = [[728, 90], [300, 250], [320, 50]];
    expect(mine(draw(set).html).map((p) => [p.href, p.size]).sort()).toEqual([["/ad/own/1", "728x90"], ["/ad/own/2", "300x250"]]);
    expect(mine(draw(set, "phone").html).map((p) => [p.href, p.size]).sort()).toEqual([["/ad/own/2", "300x250"], ["/ad/own/3", "320x50"]]);
    expect(draw(set)).toMatchObject({ read: "/", message: ".own" });
  });
  it("draws a double-size picture at half its pixels, and never an odd size or one whose bytes are another size", () => {
    expect(mine(draw([[600, 500]]).html)).toMatchObject([{ size: "300x250" }]);
    expect(mine(draw([[600, 500]], "desktop", 0, { sizes: "728x90" }).html)).toEqual([]);
    for (const odd of [[301, 250], [250, 300], [1, 1]] as Pic[]) expect(mine(draw([odd]).html)).toEqual([]);
  });
  it("never shows a page or drawing labelled as a picture, one that came late, or one that didn't come", () => {
    const s = draw(["svg", [300, 250]]);
    expect(mine(s.html).map((p) => p.href)).toEqual(["/ad/own/2"]);
    expect([...s.files.values()].some((f) => f.bytes === SVG)).toBe(false);
    for (const files of [[], [{ name: "p1.png", mime: "image/png", bytes: new Uint8Array(0), late: true }]]) expect(mine(scene(banner([[300, 250]]), files, "desktop").html)).toEqual([]);
  });
  it("always has at least two made-up ads beside the tested ones, each of another brand, and every place says it is an ad", () => {
    const all: Pic[] = [[300, 250], [336, 280], [728, 90], [970, 250], [160, 600], [300, 600], [320, 50], [320, 100]];
    for (const device of ["desktop", "phone"] as const) for (const set of [[], [all[0]!], all, Array<Pic>(10).fill([300, 250])]) for (let turn = 0; turn < 12; turn++) {
      const s = draw(set, device, turn), found = places(s.html), others = found.filter((p) => !p.own);
      expect(found).toHaveLength(device === "desktop" ? 6 : 4);
      expect(s.html.match(/Advertisement/g)).toHaveLength(found.length);
      expect(others.length).toBeGreaterThanOrEqual(2);
      expect(new Set(others.map((o) => page(s, o.href))).size).toBe(others.length);
      if (turn === 0) sound(s);
    }
  });
  it.each([["desktop", [300, 250], 4], ["desktop", [336, 280], 2], ["desktop", [728, 90], 2], ["desktop", [970, 250], 2], ["desktop", [160, 600], 2], ["desktop", [300, 600], 2], ["phone", [320, 50], 2], ["phone", [320, 100], 2], ["phone", [300, 250], 2], ["phone", [336, 280], 2]] as [Device, Pic, number][])("on a %s a banner of %j takes each of its %i places equally often", (device, size, n) => {
    const s = { subject: banner([size]), personas: everyone } as unknown as Setup, seen = new Map<string, number>();
    for (const p of everyone.filter((p) => p.device === device)) {
      const [own] = mine(scene(s.subject!, loaded([size]), device, undefined, adShown(s, p.id, device)).html);
      seen.set(own!.at, (seen.get(own!.at) ?? 0) + 1);
    }
    expect([...seen.values()]).toEqual(Array(n).fill(12 / n));
  });
  it("shares out a set too big for one page, so every size is seen as often as another", () => {
    const set: Pic[] = [[300, 250], [336, 280], [728, 90], [970, 250], [160, 600], [300, 600]], seen = Array<number>(6).fill(0);
    for (let turn = 0; turn < 12; turn++) for (const p of mine(draw(set, "desktop", turn).html)) seen[Number(p.href.split("/").at(-1)) - 1]!++;
    for (const n of seen) expect(Math.abs(n - 8)).toBeLessThanOrEqual(1);
  });
  it("draws exactly the banners the report counts as shown", () => {
    const set: Pic[] = [[300, 250], [336, 280], "svg", [728, 90], [600, 1200], [160, 600], [320, 50]];
    for (const device of ["desktop", "phone"] as const) for (let turn = 0; turn < 12; turn++) expect(mine(draw(set, device, turn).html).map((p) => Number(p.href.split("/").at(-1))).sort()).toEqual(bannersShown(banner(set), device, turn));
  });
  it("counts a click on a banner apart from a click on another ad, and numbers it by its place among the files", () => {
    const s = draw([[728, 90], "svg", [300, 250]]), own = mine(s.html).map((p) => p.href), others = places(s.html).filter((p) => !p.own).map((p) => p.href);
    expect(own.sort()).toEqual([`${ARTICLE.go}1`, `${ARTICLE.go}3`]);
    expect(bannerActs(visitOf("/", ...own))).toEqual({ clicked: [1, 3], others: 0 });
    expect(bannerActs(visitOf("/", ...others))).toEqual({ clicked: [], others: others.length });
    expect(others.every((h) => /^\/ad\/\d+$/.test(h))).toBe(true);
    expect(hrefs(s.html).filter((h) => !h.startsWith(ARTICLE.other))).toEqual([`${ARTICLE.more}1`, `${ARTICLE.more}2`]);
  });
  it("has two ordinary links, to a topic and another story, that open a plain page and count as other clicks", () => {
    for (let i = 0; i < 12; i++) {
      const s = draw([[300, 250]], i % 2 ? "phone" : "desktop", 0, { seed: `s${i}` }), headline = /<h1>(.*?)<\/h1>/.exec(s.html)![1]!, story = /<a href="\/more\/2">(.*?)<\/a>/.exec(s.html)![1]!;
      expect(BANK.articles.map((a) => a.section)).toContain(/<a href="\/more\/1">(.*?)<\/a>/.exec(s.html)![1]);
      expect(BANK.articles.map((a) => a.headline)).toContain(story);
      expect(story).not.toBe(headline);
      for (const n of [1, 2]) {
        expect(page(s, `${ARTICLE.more}${n}`)).toContain("In this study it goes no further.");
        expect(hrefs(page(s, `${ARTICLE.more}${n}`))).toEqual(["/"]);
      }
      expect(bannerActs(visitOf("/", "/more/1", "/", "/more/2"))).toEqual({ clicked: [], others: 2 });
    }
  });
  it("keeps its side column on a computer zoomed for poor sight, so no ad place falls below the article", () => {
    // 1,280 pixels at 150% are 853 wide.
    const widths = [...draw([]).html.matchAll(/@media\(max-width:(\d+)px\)/g)].map((m) => Number(m[1]));
    expect(widths.length).toBeGreaterThan(0);
    for (const w of widths) expect(w).toBeLessThan(853);
  });
  it("says where an ad goes, and leads back", () => {
    const s = draw([[300, 250]]);
    expect(page(s, "/ad/own/1")).toContain("This ad opens larkfield.example. In this study it goes no further.");
    expect(hrefs(page(s, "/ad/own/1"))).toEqual(["/"]);
    expect(page(s, "/ad/1")).toMatch(/This ad opens [a-z]+\.(?:com|co|net)\. In this study it goes no further\./);
    expect(page(draw([[300, 250]], "desktop", 0, { finalUrl: EVIL }), "/ad/own/1")).toContain("This ad opens the advertiser’s website.");
  });
  it("gives no hint of what is tested: no title, file name or address on the page", () => {
    const s = draw([[300, 250]], "desktop", 0, { brand: "larkfield.example" });
    expect(s.html).not.toMatch(/Spring offer|p1\.png|larkfield|study|test/i);
  });
  it("is the same every time for one seed, and one of six articles", () => {
    expect(draw([[300, 250]]).html).toBe(draw([[300, 250]]).html);
    expect(new Set(Array.from({ length: 60 }, (_, i) => /<h1>(.*?)<\/h1>/.exec(draw([], "desktop", 0, { seed: `s${i}` }).html)![1])).size).toBe(6);
  });
  it("comes from a bank of 6 whole articles and 8 ads, made up, with no real brand, gender or income", () => {
    expect(BANK.articles).toHaveLength(6);
    expect(BANK.ads).toHaveLength(8);
    for (const a of BANK.articles) { expect(a.paragraphs).toHaveLength(8); for (const p of a.paragraphs) expect(p.length).toBeGreaterThan(150); }
    const all = JSON.stringify(BANK);
    expect(namesBrand(all, "")).toBe(false);
    expect(all).not.toMatch(/\b(he|she|his|her|hers|him|himself|herself|man|woman|men|women|male|female|gender|income|salary|wage|wages|payroll)\b/i);
    expect(JSON.stringify(BANK.articles)).not.toMatch(/\b(ads?|advert\w*|banners?|sponsor\w*|clicks?|stud(y|ies))\b/i);
  });
});

describe("the profile", () => {
  const profile = (fields: Record<string, string> = {}, pics: Pic[] = [], over: Partial<Subject> = {}) => subject("profile", pics, { title: "Mara Quill", text: "Pots and bowls.", fields, ...over });
  const draw = (s: Subject, pics: Pic[] = [], device: Device = "desktop") => scene(s, loaded(pics), device);

  it("escapes a description, cuts it at 150 characters and has the whole of it on its own page", () => {
    const text = EVIL.repeat(15).slice(0, 400), s = draw(profile({}, [], { text }));
    sound(s);
    expect(s.html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(s.html.split("onerror").length - 1).toBeLessThan(7);
    expect(hrefs(s.html)).toContain(PROFILE.more);
    expect(page(s, PROFILE.more)).toContain(text.replace(/</g, "&lt;").replace(/>/g, "&gt;"));
    const short = draw(profile());
    expect(hrefs(short.html)).not.toContain(PROFILE.more);
    expect(short.files.has(PROFILE.more)).toBe(false);
  });
  it("cuts between whole characters", () => {
    expect(draw(profile({}, [], { text: "👩‍👩‍👧‍👦".repeat(151) })).html).toContain(`${"👩‍👩‍👧‍👦".repeat(150)}…`);
  });
  it("shows a photo profile's pictures in a grid, each opening alone, without the profile picture", () => {
    const pics = Array<Pic>(8).fill([800, 800]), s = draw(profile({ style: "photo", avatar: "p1.png" }, pics), pics);
    sound(s);
    expect(hrefs(s.html).filter((h) => h.startsWith(PROFILE.post))).toEqual([1, 2, 3, 4, 5, 6, 7].map((n) => `/post/${n}`));
    expect(srcs(page(s, "/post/3"))).toEqual(["/f/i/4"]);
    expect(srcs(s.html)[0]).toBe("/f/i/1");
  });
  it("lists a work profile's posts, each opening whole", () => {
    const long = `Third post. ${"More words. ".repeat(40)}`.trim(), s = draw(profile({ style: "work", posts: `First post\n\n${EVIL}\n\n${long}` }));
    sound(s);
    expect(hrefs(s.html).filter((h) => h.startsWith(PROFILE.post))).toEqual(["/post/1", "/post/2", "/post/3"]);
    expect(s.html).not.toContain(long);
    expect(page(s, "/post/3")).toContain(long);
  });
  it("shows whatever posts there are when the usual kind is missing", () => {
    expect(hrefs(draw(profile({ style: "photo", posts: "One\n\nTwo" })).html)).toContain("/post/2");
    expect(hrefs(draw(profile({ style: "work" }, [[800, 800]]), [[800, 800]]).html)).toContain("/post/1");
  });
  it("shows initials without a picture, or with one that can't be shown", () => {
    expect(draw(profile()).html).toContain(`<span class="face" aria-hidden="true">MQ</span>`);
    const s = draw(profile({ avatar: "p1.png" }, ["svg", "svg"]), ["svg", "svg"]);
    sound(s);
    expect(s.html).toContain(`>MQ</span>`);
    expect(s.html).toContain("Picture not shown");
    expect(srcs(s.html)).toEqual([]);
  });
  it("invents nothing: what wasn't typed isn't there", () => {
    const words = draw(profile({}, [], { text: "" })).html.replace(/<style>.*?<\/style>/s, "").replace(/<title>.*?<\/title>/, "").replace(/<[^>]+>/g, " ").trim().split(/\s+/).join(" ");
    expect(words).toBe("Profile MQ Mara Quill Follow Message");
    const full = draw(profile({ handle: "@maraquill", category: "Potter", followers: "1,240", link: "https://www.maraquill.example/shop" })).html;
    for (const w of ["@maraquill", "Potter", "1,240 followers", "maraquill.example"]) expect(full).toContain(w);
    expect(full).not.toContain("/shop");
    expect(draw(profile({ followers: "12k followers" })).html).toContain(">12k followers<");
  });
  it("has a page for each thing a visitor can do, all leading back", () => {
    const s = draw(profile({ link: "maraquill.example/shop" }));
    sound(s);
    expect(page(s, PROFILE.follow)).toContain("You followed <bdi>Mara Quill</bdi>.");
    expect(page(s, PROFILE.message)).toContain("This opens a message to <bdi>Mara Quill</bdi>. In this study it goes no further.");
    expect(page(s, PROFILE.link)).toContain(`This opens <bdi>${hostOf("https://maraquill.example")}</bdi>. In this study it goes no further.`);
    for (const p of pages(s).slice(1)) { expect(hrefs(page(s, p))).toEqual(["/"]); expect(page(s, p)).toContain("Back to the profile"); }
    expect(s).toMatchObject({ read: "/", message: ".own" });
  });
  it("keeps every typed word as words", () => {
    const f = Object.fromEntries(["handle", "category", "followers", "link", "posts"].map((k) => [k, `"><script>alert(1)</script>${EVIL}`]));
    for (const device of ["desktop", "phone"] as const) sound(draw(profile(f, [], { title: `"><script>${EVIL}`, text: EVIL }), [], device));
  });
});

describe("the screens", () => {
  const draw = (s: Subject, files: SceneFile[]) => scene(s, files, "desktop");
  const pdf = (n: number, bad: Partial<Record<number, "late" | "empty">> = {}): SceneFile[] => Array.from({ length: n }, (_, i) => ({ name: `page-${i + 1}.png`, mime: "image/png", from: "deck.pdf", bytes: bad[i + 1] ? new Uint8Array(0) : png(1280, 720), ...(bad[i + 1] === "late" ? { late: true } : {}) }));
  const DECK = { asset: "d", name: "deck.pdf", mime: "application/pdf", bytes: 100 } as unknown as Subject["files"][number];
  const next = (html: string) => /<a class="screen" href="([^"]+)"><img decoding="sync" src="([^"]+)" alt="([^"]+)"><\/a>/.exec(html)!.slice(1);

  it("clicks through from the first to a plain end, and back", () => {
    const pics: Pic[] = [[1280, 800], [1280, 2400], [1280, 800]], s = draw(subject("prototype", pics), loaded(pics));
    sound(s);
    expect(pages(s)).toEqual(["/", "/s/2", "/s/3", "/end"]);
    expect([SCREENS.first, "/s/2", "/s/3"].map((p) => next(page(s, p)))).toEqual([["/s/2", "/f/s/1", "Screen 1"], ["/s/3", "/f/s/2", "Screen 2"], ["/end", "/f/s/3", "Screen 3"]]);
    expect(["/", "/s/2", "/s/3", "/end"].map((p) => hrefs(page(s, p)).at(-1))).toEqual(["/s/2", "/", "/s/2", "/s/3"]);
    expect(page(s, "/s/2")).toContain("Screen 2 of 3");
    expect(page(s, SCREENS.end)).toContain("That was the last screen of this design.");
    expect(s.read).toBe("/");
  });
  it("puts a PDF's pages among the pictures, in the files' order", () => {
    const one = subject("prototype", [[1280, 800]]), s = draw({ ...one, files: [...one.files, DECK] }, [...pdf(4).reverse(), ...loaded([[1280, 800]])]);
    expect(pages(s)).toEqual(["/", "/s/2", "/s/3", "/s/4", "/s/5", "/end"]);
    expect(s.files.get("/f/s/5")!.name).toBe("page-4.png");
  });
  it("stops at 30, and leaves out pages that were never drawn", () => {
    const s = draw(subject("prototype", [], { files: [DECK] }), pdf(40));
    expect(next(page(s, "/s/30"))[0]).toBe("/end");
    expect(s.files.has("/s/31") || s.files.has("/f/s/31")).toBe(false);
  });
  it("keeps the place of a screen that couldn't be shown, and says so there in plain words", () => {
    const deck = draw(subject("prototype", [], { files: [DECK] }), pdf(4, { 2: "late", 4: "empty" }));
    expect(pages(deck)).toEqual(["/", "/s/2", "/s/3", "/s/4", "/end"]);
    const pics: Pic[] = ["svg", [1280, 800], [1280, 800]], one = draw(subject("prototype", pics), loaded(pics));
    for (const [s, path, n, to] of [[deck, "/s/2", 2, "/s/3"], [deck, "/s/4", 4, "/end"], [one, "/", 1, "/s/2"]] as const) {
      const html = page(s, path);
      expect(html).toContain(`Screen ${n} couldn’t be shown. That is a fault of this study, not of the design.`);
      expect(html).toContain(`<title>${missingScreen(n)}</title>`);
      expect(html).toMatch(new RegExp(`<a class="btn" href="${to}">Next screen</a>`));
      expect(html).not.toContain("<img");
      sound(s);
    }
    expect(page(one, "/s/2")).toContain("Screen 2 of 3");
    // A whole PDF that didn't come is one screen, since nobody knows how many pages it had.
    expect(pages(draw(subject("prototype", [[1280, 800]], { files: [DECK, ...subject("prototype", [[1280, 800]]).files] }), loaded([[1280, 800]])))).toEqual(["/", "/s/2", "/end"]);
  });
  it("says so when no screen can be shown", () => {
    const s = draw(subject("prototype", ["svg"]), loaded(["svg"]));
    expect(s.html).toContain("No screen could be shown.");
    expect([s.files.size, hrefs(s.html).length]).toEqual([0, 0]);
  });
  it("reads a jpeg too, and never puts a file's name on the page", () => {
    const f = { asset: "a", name: `"><script>.jpg`, mime: "image/jpeg", bytes: 1 } as unknown as Subject["files"][number], s = draw(subject("prototype", [], { files: [f], title: EVIL }), [{ name: f.name, mime: f.mime, bytes: jpeg(1280, 800) }]);
    sound(s);
    expect(s.html).toContain("Screen 1 of 1");
  });
});
