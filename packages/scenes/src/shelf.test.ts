// The shelf: an app store's results and a video app's suggestions, each item's own pages, and what may stand around the tested one.
import { describe, expect, it } from "vitest";
import { SHELF, SHELF_OTHERS, shelfActs, type OtherItem, type Subject, type Visit } from "@climbos/engine";
import BANK from "./shelf-bank.json" with { type: "json" };
import { bankShelf, fitShelf, namesBrand, scene, shelfOf, type Scene, type SceneFile } from "./index.ts";
import { DRAWINGS } from "./feed-art.ts";
import { jpeg, png } from "./pictures.fixture.ts";
import { page, pages, PIC, sound, titleOf } from "./sheet.fixture.ts";

const REAL = /App Store|Google Play|YouTube|ChatGPT|Gemini|Copilot|Perplexity|Siri|Alexa/;
const GENDER = /\b(?:wom[ae]n|m[ae]n|girls?|boys?|(?:fe)?males?|lad(?:y|ies)|gentlem[ae]n|mums?|moms?|dads?|mothers?|fathers?|husbands?|wi(?:fe|ves)|s?he|hers?|hi[ms])\b/i, INCOME = /\b(?:incomes?|salar(?:y|ies)|wages?|earn(?:s|ings?)?|wealthy?|affluent|rich)\b/i;
const TEXT = "Tidewell puts every bill in one calm list and tells you what is due this week.\nAdd a bill by photo. Tidewell reads the amount and the date.\n\n" + "It keeps a year of history, so you can see which bills went up and which ones you could stop paying. ".repeat(4).trim();
const pic = (name: string, bytes: Uint8Array = png(400, 800)): SceneFile => ({ name, mime: "image/png", bytes });
const file = (name: string, mime = "image/png") => ({ name, mime, size: 1, asset: name });

const app = (over: Partial<Subject> = {}, fields: Record<string, string> = {}): Subject => ({
  type: "appListing", title: "Tidewell", text: TEXT, files: [file("icon.png"), file("a.png"), file("b.png")], ...over,
  fields: { subtitle: "Bills on time, every time", maker: "Tidewell Works", category: "Finance", price: "", term: "bill reminder", icon: "icon.png", seed: "ab12cd34", ...fields },
});
const APP_FILES = [pic("icon.png", png(512, 512)), pic("a.png"), pic("b.png")];
const store = (s = app(), place = 1, files = APP_FILES, others?: OtherItem[]) => scene(s, files, "desktop", undefined, undefined, { place, ...(others ? { others } : {}) });

const video = (over: Partial<Subject> = {}, fields: Record<string, string> = {}): Subject => ({
  type: "youtube", title: "Pay every bill in ten minutes a week", text: "The three-list method I use.\nLinks to the lists are below.\nMusic by a friend.", files: [file("thumb.png"), file("clip.mp4", "video/mp4")], ...over,
  fields: { channel: "Tidewell Talks", topic: "money habits", seconds: "30", captions: "", seed: "ab12cd34", ...fields },
});
const frame = (at: number, over: Partial<SceneFile> = {}): SceneFile => ({ name: `frame-${at}.jpg`, mime: "image/jpeg", bytes: jpeg(640, 360), from: "clip.mp4", at, ...over });
const THUMB = pic("thumb.png", png(1280, 720)), VIDEO_FILES = [THUMB, ...[0, 1, 2, 3, 6].map((at) => frame(at))];
const noClip = (over: Partial<Subject> = {}, fields: Record<string, string> = {}) => video({ files: [file("thumb.png")], ...over }, { seconds: "", ...fields });
const suggested = (s = video(), place = 1, files = VIDEO_FILES, device: "desktop" | "phone" = "desktop") => scene(s, files, device, undefined, undefined, { place });

const rows = (html: string) => [...html.matchAll(/<li>(.*?)<\/li>/gs)].map((m) => m[1]!);
const linkOf = (row: string) => /href="([^"]+)"/.exec(row)![1]!;
/** A row's elements with everything but its words, its address and its picture's address. */
const parts = (row: string) => [...row.matchAll(/<[^>]+>/g)].map((m) => m[0].replace(/ (href|src)="[^"]*"/, " $1")).join("");
const said = (html: string, cls: string) => new RegExp(`class="${cls}"[^>]*>([^<]*)<`).exec(html)?.[1] ?? "";
const words = (html: string) => html.replace(/<style>.*?<\/style>/s, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const item = (n: number, over: Partial<OtherItem> = {}): OtherItem => ({ title: `Pellowick ${n}`, by: `Marrow Rooms ${n}`, line: "A short line", category: "Finance", body: `It keeps your lists together. This is number ${n}.`, draw: "mug", tone: 1, ...over });
const seven = (edit: (n: number) => Partial<OtherItem> = () => ({})) => [1, 2, 3, 4, 5, 6, 7].map((n) => item(n, edit(n)));

describe("the results of an app search", () => {
  it("puts the tested app at its place among seven others", () => {
    for (const place of [1, 2, 3, 4, 5]) {
      const all = rows(store(app(), place).html);
      expect(all).toHaveLength(SHELF_OTHERS + 1);
      expect(all.findIndex((r) => linkOf(r) === SHELF.own) + 1).toBe(place);
      expect(all.map(linkOf).filter((to) => to !== SHELF.own)).toEqual([1, 2, 3, 4, 5, 6, 7].map((n) => `${SHELF.other}${n}`));
    }
    expect(titleOf(store().html)).toBe("Apps for “bill reminder”");
    expect(store()).toMatchObject({ read: SHELF.own, message: ".own-item" });
  });
  it("makes every row of the same parts, whatever the listing lacks", () => {
    const lacks: [string, Subject][] = [["everything there", app()], ["no price, subtitle or category", app({}, { price: "", subtitle: "", category: "" })], ["a price", app({}, { price: "$4.99" })], ["no words", app({ text: "" }, { subtitle: "" })], ["no maker", app({}, { maker: "" })], ["no icon", app({}, { icon: "gone.png" })]];
    for (const [name, s] of lacks) for (const place of [1, 4]) {
      const all = rows(store(s, place).html);
      expect(new Set(all.map(parts)).size, name).toBe(1);
      for (const r of all) expect(said(r, "price"), name).toMatch(/\S/);
    }
  });
  it("shows a category in every row, or in none when the tested one has none", () => {
    for (const r of rows(store().html)) expect(said(r, "cat")).toMatch(/\S/);
    expect(store(app({}, { category: "", term: "bills" })).html).not.toContain('class="cat"');
  });
  it("is free all round for a free app, and one of several prices for one that costs money", () => {
    expect(rows(store().html).map((r) => said(r, "price"))).toEqual(Array(8).fill("Free"));
    for (const price of ["$4.99", "4,99 €", "¥600", "£2.99 a month", "$1,999.00", "€1.299,00", "1 299,00 €", "1\u00a0299,00\u00a0€", "₹1,29,999.00", "CHF 1’250.50", "$2,400"]) {
      const all = rows(store(app({}, { price })).html).slice(1).map((r) => said(r, "price")), paid = all.filter((p) => p !== "Free");
      expect(paid.length, price).toBeGreaterThanOrEqual(3); expect(paid.length, price).toBeLessThanOrEqual(5);
      for (const p of paid) expect(p.replace(/\d(?:[\d., \u00a0’]*\d)?/g, "#"), price).toBe(price.replace(/\d(?:[\d., \u00a0’]*\d)?/g, "#"));
      expect(new Set(paid).size, price).toBeGreaterThan(1);
      // The same decimals, and the same mark between the thousands.
      const cents = (t: string) => /[.,]\d\d(?![\d.,])/.exec(t)?.[0], mark = (t: string) => /\d([., \u00a0’])\d{3}/.exec(t)?.[1];
      for (const p of paid) { expect(cents(p), `${price}: ${p}`).toBe(cents(price)); if (mark(p)) expect(mark(p), `${price}: ${p}`).toBe(mark(price)); }
    }
  });
  it("cuts the tested line to the length of the longest other one", () => {
    for (const s of [app({}, { subtitle: "Very long words about bills ".repeat(9) }), app({ text: "One endless first line about bills ".repeat(20) }, { subtitle: "" })]) for (const place of [1, 4]) {
      const all = rows(store(s, place).html).map((r) => [...said(r, "line")].length), [mine] = all.splice(place - 1, 1);
      expect(mine).toBeLessThanOrEqual(Math.max(...all));
      expect(mine).toBeGreaterThan(10);
    }
    expect(said(rows(store(app({}, { subtitle: "" })).html)[0]!, "line")).toMatch(/^Tidewell puts/);
  });
  it("has one link in a row, its name alone, and no screenshots in the list", () => {
    for (const r of rows(store().html)) {
      expect(r.match(/<a /g)).toHaveLength(1);
      expect(/<h2[^>]*><a [^>]*>([^<]+)<\/a><\/h2>/.exec(r)?.[1]).toMatch(/\S/);
      expect(r.match(/<img /g)).toHaveLength(1);
    }
    expect(store().html).not.toContain(SHELF.shot);
  });
  it("draws an icon when the tested one can't be shown, and never serves the file", () => {
    const s = store(app(), 1, [{ name: "icon.png", mime: "image/png", bytes: PIC.svg }, ...APP_FILES.slice(1)]);
    const src = /src="([^"]+)"/.exec(rows(s.html)[0]!)![1]!;
    expect(new TextDecoder().decode(s.files.get(src)!.bytes)).toMatch(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="1080"/);
    for (const f of s.files.values()) expect(new TextDecoder().decode(f.bytes)).not.toContain("alert(1)");
    // Its drawing is none of the others'.
    const drawn = rows(s.html).map((r) => new TextDecoder().decode(s.files.get(/src="([^"]+)"/.exec(r)![1]!)!.bytes));
    expect(new Set(drawn).size).toBe(8);
  });
});

describe("an app's own pages", () => {
  it("are whole and quiet, and read the same for the tested app and the others", () => {
    const s = store();
    sound(s);
    for (const path of pages(s)) if (path !== "/") expect(page(s, path), path).toMatch(/<a [^>]*>Back to /);
    const under = (base: string) => pages(s).filter((p) => p === base || p.startsWith(`${base}/`)).map((p) => p.slice(base.length)).sort();
    expect(under(SHELF.own)).toEqual(["", "/get", "/more", "/shot/1", "/shot/2"]);
    // Others have pictures, a price, a maker and a Get button too.
    const shape = (p: string) => [...page(s, p).matchAll(/<(?:h1|h2|nav|a|img|p|div|ul|li)\b[^>]*>/g)].map((m) => m[0].replace(/(href|src)="[^"]*"/, "$1")).filter((t) => !/^<p dir/.test(t)).join("");
    for (const n of [1, 4, 7]) expect(shape(`${SHELF.other}${n}`).replace(/<a class="more" href>/, "")).toBe(shape(SHELF.own).replace(/<a class="more" href>/, ""));
  });
  it("shows the name, maker, category, price, pictures and the first 170 characters", () => {
    const s = store(), html = page(s, SHELF.own), text = words(html);
    for (const t of ["Tidewell", "Tidewell Works", "Finance", "Free", "Bills on time, every time"]) expect(text).toContain(t);
    for (const to of [SHELF.get, SHELF.more, `${SHELF.shot}1`, `${SHELF.shot}2`]) expect(html.split(`href="${to}"`), to).toHaveLength(2);
    const lead = /<div class="words">(.*?)<\/div>/s.exec(html)![1]!.replace(/<a .*?<\/a>/, "").replace(/<[^>]+>/g, "");
    expect([...lead].length).toBeLessThanOrEqual(172); expect([...lead].length).toBeGreaterThan(120);
    expect(text).not.toContain("a year of history, so you can see which bills went up and which ones");
    expect(words(page(s, SHELF.more))).toContain("which ones you could stop paying");
    expect(page(s, SHELF.more)).not.toContain('class="more"');
    expect(words(page(s, SHELF.get))).toContain("The study stops here. Count the app as downloaded.");
  });
  it("has no more link for a description that is all there", () => {
    const s = store(app({ text: "Short and plain." }));
    expect(s.files.has(SHELF.more)).toBe(false);
    expect(page(s, SHELF.own)).toContain("Short and plain.");
    sound(s);
  });
  it("says so when a screenshot can't be shown", () => {
    const s = store(app(), 1, [APP_FILES[0]!, pic("a.png", PIC.svg), APP_FILES[2]!]);
    expect(page(s, SHELF.own)).toContain("Picture not shown");
    sound(s);
  });
  it("shows no more than eight pictures", () => {
    const names = Array.from({ length: 12 }, (_, i) => `s${i}.png`), s = store(app({ files: [file("icon.png"), ...names.map((n) => file(n))] }), 1, [APP_FILES[0]!, ...names.map((n) => pic(n))]);
    expect([...s.files.keys()].filter((p) => p.startsWith(SHELF.shot))).toHaveLength(8);
  });
  it("escapes every word", () => {
    const bad = `"><img src=x onerror=alert(1)>`, s = store(app({ title: bad, text: `${bad}\n${bad.repeat(30)}` }, { subtitle: bad, maker: bad, category: bad, price: bad, term: bad }));
    for (const path of pages(s)) { expect(page(s, path)).not.toContain("<img src=x"); expect(page(s, path)).not.toContain(`""`); }
    expect(s.html).toContain("&quot;&gt;&lt;img src=x"); expect(page(s, SHELF.own)).toContain("&quot;&gt;&lt;img src=x");
    sound(s);
  });
  it("has a name for an app without one, and reads right-to-left words their own way", () => {
    const s = store(app({ title: "\u200b " }));
    for (const r of rows(s.html)) expect(words(r).trim()).toMatch(/\p{L}/u);
    expect(/<h2[^>]*><a[^>]*>([^<]*)</.exec(rows(s.html)[0]!)![1]).toMatch(/\p{L}/u);
    expect(page(store(app({ title: "دفتر الفواتير" })), SHELF.own)).toContain(`<h1 dir="auto">دفتر الفواتير</h1>`);
  });
});

describe("what a video app suggests", () => {
  it("puts the tested video at its place, every card of the same parts", () => {
    for (const [s, files] of [[video({}, { length: "8:20" }), VIDEO_FILES], [noClip({}, { length: "8:20" }), [THUMB]], [video({}, { channel: "", length: "8:20" }), VIDEO_FILES]] as const) for (const place of [1, 4]) {
      const all = rows(suggested(s, place, [...files]).html);
      expect(all).toHaveLength(8);
      expect(linkOf(all[place - 1]!)).toBe(SHELF.own);
      expect(new Set(all.map(parts)).size).toBe(1);
      for (const r of all) { expect(said(r, "long")).toMatch(/^\d+:\d\d$/); expect(r.match(/<a /g)).toHaveLength(1); }
    }
  });
  it("gives the others a mix of lengths, several under a minute", () => {
    for (const seed of ["a", "b", "c", "d", "e"]) {
      const all = rows(suggested(video({}, { seed, length: "0:30" })).html).map((r) => { const [m, s] = said(r, "long").split(":").map(Number); return m! * 60 + s!; }), [mine, ...rest] = all;
      expect(mine).toBe(30);
      expect(rest.filter((s) => s <= 60).length).toBeGreaterThanOrEqual(3);
      expect(rest.filter((s) => s > 120).length).toBeGreaterThanOrEqual(3);
      expect(new Set(rest).size).toBe(7);
      // It is neither the shortest nor the longest by rule.
      expect(rest.some((s) => s < 30)).toBe(true);
    }
  });
  it("shows the first seconds with the caption that shows then", () => {
    const s = suggested(video({}, { captions: "1\n00:00:00,000 --> 00:00:02,000\nSale ends Friday" })), html = page(s, SHELF.own), figures = [...html.matchAll(/<figure>.*?<\/figure>/gs)].map((m) => m[0]);
    expect(html).toContain("The first seconds, sound off");
    expect(figures).toHaveLength(4);
    expect(figures.map((f) => f.includes("Sale ends Friday"))).toEqual([true, true, false, false]);
    expect(page(s, SHELF.watch).match(/<figure>/g)).toHaveLength(5);
    expect(html.split(`href="${SHELF.watch}"`)).toHaveLength(2);
    expect(page(s, SHELF.watch)).toContain(`href="${SHELF.sound}"`);
    expect(html).not.toMatch(/<video|<audio|autoplay/);
    sound(s);
  });
  it("adds what is said once the sound is on", () => {
    const speech: SceneFile = { name: "speech.json", mime: "application/json", from: "clip.mp4", bytes: new TextEncoder().encode(JSON.stringify([{ from: 0, to: 2, text: "Hello there" }])) };
    const s = suggested(video(), 1, [...VIDEO_FILES, speech]);
    expect(page(s, SHELF.watch)).not.toContain("Hello there");
    expect(page(s, SHELF.sound)).toContain("Hello there");
    expect(page(suggested(), SHELF.sound)).toContain("You can’t make out any words.");
  });
  it("has others with no words in their sound, and others with more to read", () => {
    for (let k = 0; k < 20; k++) {
      const s = suggested(video({}, { seed: `q${k}` })), at = [1, 2, 3, 4, 5, 6, 7].map((n) => `${SHELF.other}${n}`), quiet = at.filter((p) => page(s, `${p}/watch/sound`).includes("You can’t make out any words."));
      expect(quiet.length).toBeGreaterThanOrEqual(2); expect(quiet.length).toBeLessThanOrEqual(3);
      for (const p of quiet) expect(page(s, `${p}/watch/sound`)).not.toContain("What is said");
      const more = at.filter((p) => s.files.has(`${p}/more`)).length;
      expect(more, `q${k}`).toBeGreaterThan(0); expect(more, `q${k}`).toBeLessThan(7);
      sound(s);
    }
  });
  it("never lets a video speak that says it has no talking", () => {
    for (const x of BANK.videos.filter((v) => /no (?:talking|voice)/i.test(v.body))) {
      const s = scene(video(), VIDEO_FILES, "desktop", undefined, undefined, { place: 1, others: [...seven().slice(0, 6), { ...x, category: "" }] });
      expect(page(s, `${SHELF.other}7/watch/sound`), x.title).toContain("You can’t make out any words.");
    }
  });
  it("says so without an opening, for every video alike", () => {
    for (const [s, files] of [[noClip(), [THUMB]], [video(), [THUMB]], [video(), [THUMB, frame(0, { late: true, bytes: new Uint8Array() })]]] as const) {
      const got = suggested(s, 1, [...files]);
      for (const p of [SHELF.own, `${SHELF.other}2`]) { expect(page(got, p)).toContain("This video has no opening to show."); expect(page(got, p)).not.toContain("Keep watching"); }
      expect(got.files.has(SHELF.watch)).toBe(false);
      sound(got);
    }
  });
  it("gives the others an opening of their own", () => {
    const s = suggested();
    expect(page(s, `${SHELF.other}3`).match(/<figure>/g)).toHaveLength(4);
    for (const p of ["", "/watch", "/watch/sound", "/save"]) expect(s.files.has(`${SHELF.other}3${p}`), p).toBe(true);
  });
  it("shows two lines of the description and the rest behind more", () => {
    const s = suggested(), html = page(s, SHELF.own);
    expect(html).toContain("Links to the lists are below."); expect(html).not.toContain("Music by a friend.");
    expect(page(s, SHELF.more)).toContain("Music by a friend.");
    expect(words(page(s, SHELF.save))).toContain("Saved.");
  });
  it("shows a grey box for a thumbnail that can't be shown", () => {
    const s = suggested(video(), 1, [pic("thumb.png", PIC.svg), ...VIDEO_FILES.slice(1)]);
    expect(rows(s.html)[0]).toContain("Picture not shown"); expect(page(s, SHELF.own)).toContain("Picture not shown");
    sound(s);
  });
  it("is one column on a phone, with nothing set wider than the screen", () => {
    const html = suggested(video(), 1, VIDEO_FILES, "phone").html, css = /<style>(.*?)<\/style>/s.exec(html)![1]!;
    expect(css).toMatch(/\.videos\{[^}]*grid-template-columns:minmax\(0,1fr\)/);
    expect(css).not.toMatch(/repeat\(3/);
    for (const [, px] of css.matchAll(/(?<!max-)(?<!max-width:)\bwidth:(\d+)px/g)) expect(Number(px)).toBeLessThanOrEqual(390);
    expect(suggested().html).toMatch(/repeat\(3,minmax\(0,1fr\)\)/);
  });
});

it("counts in the engine as what was done", () => {
  const steps = [SHELF.list, `${SHELF.other}2`, SHELF.list, SHELF.own, `${SHELF.shot}1`, SHELF.get].map((p) => ({ url: `https://scene.climbos.invalid${p}` }));
  expect(shelfActs({ steps } as unknown as Visit)).toMatchObject({ opened: true, got: true, shots: 1, others: 1, first: "other" });
});

it("no page names a real store, app or maker, a gender or an income", () => {
  const all: Scene[] = [...["a", "b", "c", "d"].flatMap((seed) => [store(app({}, { seed })), suggested(video({}, { seed }))])];
  for (const s of all) for (const p of pages(s)) { const t = words(page(s, p)); expect(t, p).not.toMatch(REAL); expect(t, p).not.toMatch(GENDER); }
});

describe("the built-in apps and videos", () => {
  it("are 24 apps and 32 videos, whole, made up and within the limits a written one has", () => {
    for (const look of ["apps", "videos"] as const) {
      const all = BANK[look];
      const many = look === "apps" ? 24 : 32; expect(all).toHaveLength(many);
      expect(new Set(all.map((x) => x.title)).size).toBe(many); expect(new Set(all.map((x) => x.by)).size).toBe(many);
      for (const x of all) {
        const t = `${x.title} ${x.by} ${x.line} ${x.category} ${x.body}`;
        expect(namesBrand(t, ""), x.title).toBe(false); expect(t).not.toMatch(REAL); expect(t).not.toMatch(GENDER); expect(t).not.toMatch(INCOME);
        expect(DRAWINGS).toContain(x.draw); expect(x.category !== "").toBe(look === "apps");
      }
      // In fours, since a written shelf needs that many.
      for (let i = 0; i < many; i += 4) expect(fitShelf(all.slice(i, i + 4), look, { title: "", by: "" })).toHaveLength(4);
    }
  });
  it("are the same for the same seed, and others for another", () => {
    for (const look of ["apps", "videos"] as const) {
      expect(bankShelf(look, "budget", "one")).toEqual(bankShelf(look, "budget", "one"));
      expect(bankShelf(look, "budget", "one")).toHaveLength(SHELF_OTHERS);
      expect(bankShelf(look, "zzz", "one")).not.toEqual(bankShelf(look, "zzz", "two"));
      expect(bankShelf(look, "", "one", 24)).toHaveLength(24);
      expect(Object.keys(bankShelf(look, "", "one")[0]!).sort()).toEqual(["body", "by", "category", "draw", "line", "title", "tone"]);
    }
  });
  it("lean to apps for what was searched", () => {
    for (const seed of ["one", "two", "three"]) {
      expect(bankShelf("apps", "budget planner", seed).some((x) => x.title.startsWith("Pennywick"))).toBe(true);
      expect(bankShelf("apps", "Workouts at home", seed).some((x) => x.title === "Liftnote")).toBe(true);
    }
  });
  it("lean to videos on the tested one's topic, and never all of them", () => {
    const near: [string, RegExp][] = [["money habits", /money|budget|bill|spend/i], ["Baking for beginners", /loaf|cake|bak/i], ["bike repair", /tyre|bike/i], ["gardening", /garden|plant/i], ["learning languages", /language/i], ["productivity at work", /work|desk|week|email|inbox/i]];
    for (const [topic, about] of near) for (const seed of ["one", "two", "three", "four"]) {
      const got = bankShelf("videos", topic, seed).filter((x) => about.test(`${x.title} ${x.line} ${x.body}`));
      expect(got.length, `${topic} ${seed}`).toBeGreaterThan(0); expect(got.length, `${topic} ${seed}`).toBeLessThan(7);
    }
    expect(shelfOf(video()).others.some((x) => /money|budget|bill|spend/i.test(x.title))).toBe(true);
    for (const x of BANK.videos) expect(x.words, x.title).toMatch(/^[a-z ]{10,}$/);
  });
});

describe("written items", () => {
  const own = { title: "Tidewell", by: "Tidewell Works" };
  it("are dropped one by one", () => {
    expect(fitShelf(seven(), "apps", own)).toHaveLength(7);
    expect(fitShelf(seven((n) => (n === 1 ? { title: "Spotify Lite" } : n === 2 ? { body: "It is <b>good</b>." } : {})), "apps", own)).toHaveLength(5);
    expect(fitShelf(seven((n) => (n < 5 ? { by: "Google" } : {})), "apps", own)).toBeNull();
    const bad: Partial<OtherItem>[] = [{ title: " " }, { title: "\u200b" }, { by: "" }, { title: "tidewell" }, { by: "TIDEWELL WORKS" }, { title: "Tidewell: Bills" }, { title: "x".repeat(71) }, { by: "x".repeat(41) }, { line: "x".repeat(61) }, { body: "x".repeat(601) }, { category: "" }, { category: "x".repeat(41) }, { title: 4 as never }, { body: "Ask Siri to add a bill." }, { title: "Duolingo Buddy" }, { by: "Headspace" }, { body: "Made for busy women." }, { body: "Enter your salary first." }, { title: "Pellowick 1" }];
    for (const b of bad) expect(fitShelf(seven((n) => (n === 3 ? b : {})), "apps", own), JSON.stringify(b)).toHaveLength(6);
    for (const raw of [null, "x", {}, [], [null, 1, "a"], seven().slice(0, 3)]) expect(fitShelf(raw, "apps", own)).toBeNull();
  });
  it("name no finance app that exists", () => {
    for (const name of ["Expensify", "Zelle", "Cash App", "Truebill", "Simplifi", "Bitwarden", "Credit Karma", "EveryDollar", "Monarch Money", "Afterpay", "SoFi"]) for (const b of [{ title: name }, { by: `${name} Inc` }, { body: `Works well with ${name}.` }]) expect(fitShelf(seven((n) => (n === 3 ? b : {})), "apps", own), JSON.stringify(b)).toHaveLength(6);
    for (const name of ["Chime", "Acorns", "Wise", "Cleo"]) expect(fitShelf(seven((n) => (n === 3 ? { title: name } : {})), "apps", own), name).toHaveLength(6);
    expect(fitShelf(seven((n) => (n === 3 ? { body: "A chime tells you a bill is due. It simplifies your cash. A wise way to save." } : {})), "apps", own)).toHaveLength(7);
  });
  it("keep one with an unknown drawing, and get one from its name", () => {
    const got = fitShelf(seven((n) => (n === 2 ? { draw: "dragon", tone: -4 } : n === 3 ? { draw: "toString" } : {})), "apps", own)!;
    expect(got).toHaveLength(7);
    for (const x of got) { expect(DRAWINGS).toContain(x.draw); expect(x.tone).toBeGreaterThanOrEqual(0); }
    expect(fitShelf(got, "apps", own)).toEqual(got);
  });
  it("are no more than seven, and a video has no category", () => {
    expect(fitShelf([...seven(), item(8), item(9)], "apps", own)).toHaveLength(SHELF_OTHERS);
    expect(fitShelf(seven((n) => ({ category: n === 1 ? "" : "Finance" })), "videos", own)!.map((x) => x.category)).toEqual(Array(7).fill(""));
  });
  it("ordinary words pass", () => {
    const fine: Partial<OtherItem>[] = [{ body: "Signal a turn. Keep calm and mint your own cards." }, { title: "The human map" }, { body: "It manages menus." }];
    for (const f of fine) expect(fitShelf(seven((n) => (n === 3 ? f : {})), "apps", own), JSON.stringify(f)).toHaveLength(7);
  });
  it("are filled up from the built-in ones, never with the tested app or the same one twice", () => {
    const from = (shelf: unknown, over: Partial<Subject> = {}) => shelfOf(app(over, { shelf: typeof shelf === "string" ? shelf : JSON.stringify(shelf) }));
    const some = from(seven((n) => (n < 4 ? { by: "Google" } : {})));
    expect(some.written).toBe(true); expect(some.others).toHaveLength(7); expect(some.others.slice(0, 4).map((x) => x.title)).toEqual([4, 5, 6, 7].map((n) => `Pellowick ${n}`));
    for (const broken of ["", "{", "null", JSON.stringify(seven().slice(0, 3))]) { const got = from(broken); expect(got.written).toBe(false); expect(got.others).toHaveLength(7); }
    for (const x of BANK.apps) expect(from("", { title: x.title }).others.map((o) => o.title)).not.toContain(x.title);
    expect(shelfOf(video()).others.every((x) => x.category === "")).toBe(true);
    const drawn = store(app({}, { shelf: JSON.stringify(seven()) }));
    expect(rows(drawn.html).slice(1).map((r) => words(r))).toEqual(expect.arrayContaining([expect.stringContaining("Pellowick 7")]));
  });
});
