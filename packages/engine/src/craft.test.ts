// The small faults people notice, from what the browser measured to what a report says.
import { expect, test } from "vitest";
import { craftChecks, hintFor, FAULTS, TELL, technical, toldFaults, wordCraft, type Audit, type Craft, type CraftPage, type FileSeen } from "./index.ts";

const page = (x: Partial<CraftPage> = {}): CraftPage => ({ url: "https://tea.example/", title: "Tea from one farm", description: "Loose leaf tea", canonical: "", lang: "en", other: "", icon: true, iconUrl: "", shareImage: "https://tea.example/share.png", badData: 0, privacy: true, asks: false, english: true, blocking: 2, notLazy: 0, pictures: [], ...x, found: { words: { n: 0, of: 9, spots: [] }, ...x.found } });
const file = (x: Partial<FileSeen> = {}): FileSeen => ({ url: "https://tea.example/a.js", status: 200, kind: "script", size: 1000, packed: true, kept: true, ...x });
const spot = (say: string) => ({ say, selector: "p", snippet: "<p>" }), site = (x: Partial<Craft> = {}): Craft => ({ desktop: [page()], phone: [page()], files: [], ...x });
const of = (x: Partial<Craft>, id: string) => craftChecks(site(x)).find((c) => c.id === id);

test("a tidy site gets no warning, nothing is graded, and nothing is said about what wasn't there to look at", () => {
  const all = craftChecks(site());
  expect(all.filter((c) => c.result !== "pass")).toEqual([]); expect(all.every((c) => c.weight === 0)).toBe(true);
  expect(all.map((c) => c.id)).not.toEqual(expect.arrayContaining(["pictures"])); expect(technical({ pages: [], checks: all } as unknown as Audit)).toBeNull(); expect(craftChecks({ desktop: [], phone: [], files: [] })).toEqual([]);
});
test("a fault in the menu of every page is told once, with each example's place", () => {
  const found = { pictures: { n: 1, of: 4, spots: [spot("logo.png")] } }, c = of({ desktop: [page({ found }), page({ url: "https://tea.example/two", found })], phone: [page({ found })] }, "pictures")!;
  expect([c.result, c.detail, c.examples]).toEqual(["fail", "1 picture doesn’t load, so people see an empty space or a broken sign.", ["logo.png"]]); expect(c.places).toHaveLength(1);
  expect(of({ desktop: [page({ found: { pictures: { n: 9, of: 9, spots: Array.from({ length: 6 }, (_, n) => spot(`${n}.png`)) } } })], phone: [] }, "pictures")!.detail).toMatch(/^9 pictures don’t load/);
});
test("a missing script is worse than a missing picture, and a server that turns climbOS away proves nothing", () => {
  expect(of({ files: [file(), file({ url: "https://tea.example/gone.js", status: 404 })] }, "files")).toMatchObject({ result: "fail", examples: ["404: tea.example/gone.js"] });
  expect(of({ files: [file({ url: "https://tea.example/p.png", status: 410, kind: "image" })] }, "files")!.result).toBe("warning");
  expect(of({ files: [file({ status: 403 }), file({ url: "https://tea.example/favicon.ico", status: 404 })] }, "files")!.result).toBe("pass");
});
test("pictures count as too large only when they are shown much smaller, or are huge", () => {
  const url = "https://cdn.example/p.jpg", files = [file({ url, kind: "image", size: 400_000 })];
  expect(of({ files, desktop: [page({ pictures: [{ url, natural: 2160, shown: 258 }] })] }, "heavyPictures")).toMatchObject({ result: "warning", examples: ["400 KB, 2160 pixels wide, shown at 258: cdn.example/p.jpg"] });
  expect(of({ files, desktop: [page({ pictures: [{ url, natural: 2160, shown: 1200 }] })] }, "heavyPictures")!.result).toBe("pass");
  // Shown small in one place and large in another: the file has to fit the large one.
  expect(of({ files, desktop: [page({ pictures: [{ url, natural: 2160, shown: 1200 }, { url, natural: 2160, shown: 100 }] })] }, "heavyPictures")!.result).toBe("pass");
});
test("dark mode fails only when it is harder to read than the light look", () => {
  expect(of({ dark: { light: 2, faint: 30, of: 100, examples: ["1.4:1 “Tea”"] } }, "dark")).toMatchObject({ result: "fail", detail: "The site has a dark look, and 30 of 100 texts are too faint in it. In its light look it’s 2." });
  expect(of({ dark: { light: 30, faint: 30, of: 100, examples: [] } }, "dark")!.result).toBe("pass"); expect(of({}, "dark")).toBeUndefined();
});
test("the certificate, a wrong address and the other ways to type it", () => {
  expect(of({ certificate: 3 }, "certificate")).toMatchObject({ result: "fail", detail: "The certificate behind the padlock runs out in 3 days. After that, browsers warn people away." }); expect(of({ certificate: 60 }, "certificate")!.result).toBe("pass");
  expect(of({ missing: { status: 404, home: true } }, "notFound")!.result).toBe("pass"); expect(of({ missing: { status: 200, home: true } }, "notFound")!.detail).toContain("as if the page existed");
  expect(of({ ways: [{ typed: "http://tea.example", opens: true, same: true }, { typed: "https://www.tea.example", opens: false, same: false }] }, "oneAddress")).toMatchObject({ result: "fail", detail: "https://www.tea.example doesn’t open." });
  expect(of({ ways: [] }, "oneAddress")).toBeUndefined();
});
test("one page under two addresses isn't two pages with the same title", () => {
  const at = (url: string, canonical = "") => page({ url, canonical });
  expect(of({ desktop: [at("https://tea.example/a?x=1", "https://tea.example/a"), at("https://tea.example/a", "https://tea.example/a")] }, "sameTitles")).toBeUndefined();
  expect(of({ desktop: [at("https://tea.example/a"), at("https://tea.example/b")] }, "sameTitles")!.detail).toBe("2 pages share a title, and 2 pages share a description, so they look the same in search results.");
  expect(of({ desktop: [at("https://tea.example/", "https://other.example/")] }, "canonical")).toMatchObject({ result: "fail", examples: ["tea.example/ names other.example/"] });
});
test("every new check that can go wrong comes with advice, and the writer is told only of ones that exist", () => {
  const all = ["pictures", "sharp", "stretched", "overlap", "cutText", "leftovers", "letters", "slips", "year", "comfort", "altWords", "linkWords", "sound", "captions", "anchors", "testLinks", "contacts", "social", "phoneZoom", "required", "paste", "sendSafe"];
  const found = Object.fromEntries(all.map((id) => [id, { n: 1, of: 1, spots: [spot("x")] }])), bad = page({ found, other: "Greek", asks: true, privacy: false, title: "Tea ".repeat(30), canonical: "https://other.example/", shareImage: null, badData: 1, blocking: 30, notLazy: 20 });
  const checks = craftChecks({ desktop: [bad, page({ ...bad, url: "https://tea.example/b" })], phone: [bad], files: [file({ status: 404 }), ...Array.from({ length: 12 }, (_, n) => file({ url: `https://tea.example/${n}.woff2`, kind: "font", size: 90_000, packed: false, kept: false })), file({ url: "https://tea.example/big.css", kind: "stylesheet", size: 90_000, packed: false }), file({ url: "https://x.example/p.png", kind: "image", size: 5_000_000 })], over: { looked: 2, faint: [spot("a")] }, widths: [{ width: 768, over: 90, spot: spot("w") }], covers: [{ device: "phone", share: 0.6, names: ["Join"] }], dark: { light: 0, faint: 9, of: 10, examples: [] }, still: { n: 1, names: ["Sale"] }, pressed: { tried: 1, dead: [spot("Buy")] }, missing: { status: 200, home: true }, ways: [{ typed: "http://tea.example", opens: true, same: false }], certificate: 1, named: [{ what: "icon", url: "https://tea.example/favicon.ico", status: 404 }] });
  expect(checks.filter((c) => c.result === "pass").map((c) => c.id)).toEqual([]); expect(checks.filter((c) => !hintFor(c)).map((c) => c.id)).toEqual([]); expect(new Set(checks.map((c) => c.id)).size).toBe(checks.length);
  expect(TELL.filter((id) => !["textSize", "emptyLinks"].includes(id) && !checks.some((c) => c.id === id))).toEqual([]); for (const c of checks) expect(c.detail, c.id).toMatch(/^\S.*\.$/);
});

test("words of anything else: filler and slips are found, a name's blank only where it has no place, and other languages aren't judged by English", () => {
  const say = (t: string, blanks = false) => wordCraft([t], blanks).filter((c) => c.result !== "pass").map((c) => `${c.id} ${c.examples.length}`);
  expect(say("Hello {{first_name}}, this is for you and your team from our shop.")).toEqual(["leftovers 1"]); expect(say("Hello {{first_name}}, this is for you and your team from our shop.", true)).toEqual([]);
  expect(say("Your headline here. We recieve orders for you and your team with care from the farm.")).toEqual(["leftovers 1", "slips 1"]);
  expect(wordCraft(["Wir liefern jeden Tag frische Tees aus einem kleinen Garten."], false).map((c) => c.id)).toEqual(["leftovers"]); expect(wordCraft(["  "], false)).toEqual([]);
});

test("a report shows the measured faults worst first, and none a visitor's problem already tells", () => {
  const checks = craftChecks(site({ desktop: [page({ found: { year: { n: 1, of: 1, spots: [spot("© 2019")] }, pictures: { n: 1, of: 1, spots: [spot("a.png")] }, stretched: { n: 1, of: 1, spots: [spot("b.png")] }, sound: { n: 1, of: 1, spots: [spot("v")] } } })] }));
  expect(toldFaults(checks).map((c) => c.id)).toEqual(["pictures", "sound", "year"]); expect(toldFaults(checks, ["pictures", null, undefined]).map((c) => FAULTS[c.id])).toEqual(["Sound starts by itself", "The footer shows an old year"]);
});

test("the language is told by the words, not by what the page says of itself", () => {
  const german = "Unsere Tees kommen von einem kleinen Hof und werden im Frühling von Hand gepflückt, danach langsam getrocknet und mit der Post zu Ihnen nach Hause geschickt. ".repeat(4), slips = { slips: { n: 1, of: 1, spots: [spot("“recieve”")] } };
  const c = craftChecks(site({ desktop: [page({ sample: german, lang: "en", found: slips })] })); expect(c.find((x) => x.id === "langRight")).toMatchObject({ result: "fail", detail: "The page says its language is “en”, but most of its text is in German. Screen readers will pronounce it wrong." }); expect(c.some((x) => x.id === "slips")).toBe(false);
  expect(of({ desktop: [page({ sample: german, lang: "de" })] }, "langRight")!.result).toBe("pass");
});
