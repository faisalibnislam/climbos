// A team's own look on everything it shares. A team that never set one gets the pages it got before there was a look, byte for byte.
import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import * as E from "../src/index.ts";
import { PAGES, website } from "./brand-pages.ts";

const brand: E.Brand = { company: "Airly & Co", color: "#ffe066", website: "airly.example", footer: "Airly, since 2019" }, LOGO = "data:image/png;base64,bG9nbw==";
const mark = (html: string) => createHash("sha256").update(html).digest("hex").slice(0, 16);

describe("a team without a look", () => {
  /** Without branding, with a color, with a logo, and with a color that is none. When one of these changes on purpose, its line here changes in the same commit. */
  const MARKS: Record<string, string> = {
    report: "66c32cf89cebd970 40f36d4adda18b44 6fec3ac6edbee711 3148dbaeed1d147d",
    parts: "7c2a8698dd9dda1f 2002ae2646d714d6 aa3fba39c0adf59e 1c56d611cb01f727",
    pdf: "6c1edc1798c6bd6d 33f70a80d13a336e 1ff4220a303056d3 277a1827a88d6364",
    quick: "21e979f38385c4c8 b47cee0f464c00a4 454ffa4aec6d3d21 ad6a7eb3d4e5c03d",
    battle: "aeb4c836af7b54bf 8e89986b14b2248f 9969c902b20692bf c5495e66d58d12fb",
    novel: "bf9a5a7cc8193a36 e1f67854ff474530 f39270167c2e952d 5f34515477c721a9",
    film: "369887fdbf30f01b d47622f41e9d5beb 90e38143687385f9 ca346f2048afb354",
    pricing: "ca8f8993360b96c9 8acb8807ab0e7ca0 b4aa77bb080ef64e 4e402b12a25fc685",
    slides: "8a0863c6c37c1831 0ad69fb7066f7186 7ae44a80025ec1dc e6d215ce8c3eb00e",
    battleSlides: "fd5b510b733631f3 7856e10cd73dc896 e02a28acb2d13ddf a64de33718192bf0",
    comparison: "4cef661d05800f5e b10933b9f7de6ace 7893886b15ef2774 7c92128fe1dfbbc9",
    comparisonOfThree: "1a0361f24737ef18 d529d549f577f5de ff1915ec41dc40d2 583e2b3e1ed0ce02",
    journey: "5100973d86ea6293 80455987cc516096 1a13c1a5a717b576 2c531abdc6813923",
    campaign: "d2743cd9a978f5ad 61785da803504fad 1a6acbe4edc1d363 ffdff6fbcda3442c",
    access: "8dabac2e18d078c7 4895e5ae1fde2ae2 79585a02ec2d44ef 9c5de82bfbc8d052",
    review: "1f05156a9705fb55 bf345dcd52081a4a 173a81bee6c08c26 3e8e94632c46ad3f",
    reviewPdf: "7dbf4d6b1f76324e 5c9cc0b3f9089468 d863536c81df8ebd e49d5829b691b5b9",
  };
  const all = [null, brand, { ...brand, logo: LOGO }, { ...brand, color: "blue", footer: "", website: "" }];
  test.each(Object.keys(PAGES))("gets today's page: %s", (name) => { expect(all.map((b) => mark(PAGES[name]!(b))).join(" ")).toBe(MARKS[name]); });
});

const FONT = "data:font/woff2;base64,Zm9udA==", png = (x: string) => `data:image/png;base64,${Buffer.from(x).toString("base64")}`;
/** What a team's look is when it set this. */
const look = (part: unknown, color = brand.color) => E.cleanLook(part, E.usualLook(color));
const dark = { width: 600, height: 100, shade: "#20242c" }, white = { width: 600, height: 100, shade: "#ffffff" };
const whole = (part: unknown = {}, more: Partial<E.Brand> = {}): E.Brand => ({ ...brand, look: look({ corners: 8, ...(part as object) }, more.color), logos: { wide: png("wide") }, drawn: { wide: dark }, ...more });
const FULL = { heading: "playfair-display", text: "own", corners: 0, color: { header: "#ffd400", button: "#c2185b" }, report: { intro: "Hello Ann,\nhere is what we found.\n\nRead the first part first.", button: { label: "Book a call", url: "https://airly.example/call?a=1&b=2" } } };
const full = () => whole(FULL, { fonts: { heading: { name: "Playfair Display", src: FONT }, text: { name: "Acme Sans", src: FONT } } });
const styles = (html: string) => [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join("\n"), body = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/g, "").replace(/^[\s\S]*?<body/, "<body");
const rule = (html: string) => /http-equiv="?Content-Security-Policy"? content="([^"]*)"/.exec(html)![1]!;
const parts = (b: E.Brand) => E.brandParts(b, { beside: "larkmoor.example", bar: true, made: "" });

describe.each(Object.keys(PAGES))("a page with a look: %s", (name) => {
  const html = PAGES[name]!(full()), css = styles(html), said = body(html);
  test("carries the logo, both fonts, the colors, the corners, the introduction, the button and the footer", () => {
    expect(said).toContain(png("wide")); expect(css).toMatch(/'Playfair Display',Georgia/); expect(css).toMatch(/'Acme Sans',Arial/); expect(css.match(/@font-face/g)).toHaveLength(2);
    expect(css).toContain("#ffd400"); expect(css).toContain("#c2185b"); expect(css).not.toMatch(/border-radius:(?!0|50%)/);
    expect(said).toContain("Hello Ann,<br>here is what we found.</p>"); expect(said).toMatch(/<a href="https:\/\/airly\.example\/call\?a=1&amp;b=2"[^>]*>Book a call<\/a>/); expect(said).toContain("Airly, since 2019 · airly.example");
  });
  test("fetches nothing, and its rule allows no more than it needs", () => {
    expect(rule(html)).toBe("default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:"); expect(html).not.toMatch(/(?:src=["']?|url\(["']?)(?!data:|#|["')])/); expect(html).not.toMatch(/<script|@import/i);
    expect(rule(PAGES[name]!(whole({ corners: 4 })))).toBe("default-src 'none'; img-src data:; style-src 'unsafe-inline'");
  });
  test("says that the visitors are simulated, and never whose tool it is", () => { expect(said).toMatch(/simulat/i); for (const b of [full(), whole({ logo: { show: "name" }, header: "banner" })]) expect(PAGES[name]!(b)).not.toMatch(/climbos|claude/i); });
  test("writes typed words as words", () => {
    const nasty = `</style><script>alert("1")</script>`, bad = PAGES[name]!(whole({ heading: "own", logo: { show: "name" }, report: { intro: nasty, button: { label: "<b>Go</b>", url: "https://a.example/" } } }, { company: nasty, footer: nasty, website: nasty, fonts: { heading: { name: "x';}</style>", src: "data:font/woff2;base64,AA==')}</style><script>" } } }));
    expect(bad).not.toMatch(/<script|<b>Go</); expect(body(bad)).toContain("&lt;b&gt;Go&lt;/b&gt;"); expect(styles(bad)).not.toContain("@font-face");
  });
});

test("a look that changes nothing on a page leaves it as it is", () => {
  for (const part of [{}, { email: { signName: "Ann Lee", address: "1 High Street" } }]) for (const name of ["report", "slides", "review"]) expect(PAGES[name]!({ ...brand, logo: LOGO, look: look(part) })).toBe(PAGES[name]!({ ...brand, logo: LOGO }));
});

describe("the logo", () => {
  const both = { wide: png("wide"), wideDark: png("wideDark"), square: png("square") }, drawn = { wide: dark, wideDark: white, square: dark };
  const bar = (part: unknown, more: Partial<E.Brand> = {}) => parts(whole(part, { logos: both, drawn, ...more })).bar;
  test("stands on the header's color: on its white plate, or the version that shows there", () => {
    expect(bar({ color: { header: "#20242c" } })).toMatch(/br-plate.*img/); expect(bar({ color: { header: "#20242c" } })).toContain(png("wide"));
    const bare = bar({ color: { header: "#20242c" }, logo: { plate: false } }); expect(bare).toContain(png("wideDark")); expect(bare).not.toMatch(/br-plate|br-dark/);
    expect(bar({ logo: { plate: false } })).toContain(png("wide")); expect(bar({ logo: { show: "square" } })).toContain(png("square"));
  });
  test("on a white header a dark page has the version for dark, and only there", () => {
    const b = bar({ header: "white" }); expect(b).toMatch(new RegExp(`br-light[^>]*>(?:(?!br-dark).)*${png("wide")}`)); expect(b).toMatch(new RegExp(`br-dark[^>]*>.*${png("wideDark")}`));
    // Without one it stands on a white plate there.
    expect(bar({ header: "white" }, { logos: { wide: png("wide") }, drawn: { wide: dark } })).toMatch(/br-dark[^>]*>.*br-plate/);
  });
  test("one that would vanish gives way to the name", () => {
    const b = bar({ header: "white" }, { logos: { wide: png("wide") }, drawn: { wide: white } }); expect(b).toMatch(/br-light[^>]*><b>Airly &amp; Co<\/b>/); expect(b).toMatch(/br-dark[^>]*>.*img/);
    expect(bar({}, { logos: {}, drawn: {} })).toContain("<b>Airly &amp; Co</b>"); expect(bar({ logo: { show: "name" } })).not.toContain("<img");
  });
  test("keeps its shape at the height that was set, on the left or in the middle", () => {
    const b = parts(whole({ logo: { height: 48, align: "center" } })); expect(b.bar).toMatch(/--ratio:6/); expect(b.css).toMatch(/--logo:48px/); expect(b.bar).toMatch(/class="br-bar br-middle"/); expect(parts(whole()).bar).not.toContain("br-middle");
  });
  test("a banner stands over the bar, and without its picture the header has its color", () => {
    const b = parts(whole({ header: "banner" }, { logos: { wide: png("wide"), banner: png("banner") } })); expect(b.bar.indexOf(png("banner"))).toBeLessThan(b.bar.indexOf(png("wide"))); expect(b.css).toMatch(/--br-ground:light-dark\(#ffffff,/);
    const none = parts(whole({ header: "banner" })); expect(none.bar).not.toContain("br-banner"); expect(none.css).toContain("--br-ground:light-dark(#ffe066,#ffe066)");
  });
});

describe("the colors", () => {
  /** The two values of a color, on a light page and on a dark one. */
  const pair = (css: string, name: string) => new RegExp(`--${name}:light-dark\\((#[0-9a-f]{6}),(#[0-9a-f]{6})\\)`).exec(css)!.slice(1) as [string, string];
  test.each(["#ffd400", "#111111", "#ffffff", "#8899aa", "#243c8f"])("%s: words can be read on it and in it, light and dark", (color) => {
    const { css } = parts(whole({ color: { header: color, button: color } })), [bg, nightBg] = pair(css, "bg");
    for (const [n, ground] of [bg, nightBg].entries()) for (const name of ["accent", "text", "muted"]) expect(E.contrast(pair(css, name)[n]!, ground), name).toBeGreaterThanOrEqual(4.5);
    expect(pair(css, "br-ground")).toEqual([color, color]); for (const word of ["br-words", "br-soft"]) expect(E.contrast(pair(css, word)[0], color), word).toBeGreaterThanOrEqual(4.5);
    expect(css).toContain(`background:${color};color:${E.readable(color)}`);
  });
  test("a page follows the reader's light or dark, and paper is light", () => {
    const { css } = parts(whole({ color: { paper: "#fdf6e3" } })); expect(css).toContain(":root{color-scheme:light dark"); expect(pair(css, "bg")[0]).toBe("#fdf6e3"); expect(E.readable(pair(css, "bg")[1])).toBe("#ffffff"); expect(css).toMatch(/@media print\{:root\{color-scheme:light;--bg:#ffffff/);
  });
  test("dark paper makes the page dark for everyone, but not in print", () => {
    const { css } = parts(whole({ color: { paper: "#101820", ink: "#f5f1e8" } })); expect(css).toContain(":root{color-scheme:dark"); expect(pair(css, "bg")).toEqual(["#ffffff", "#101820"]); expect(pair(css, "text")[1]).toBe("#f5f1e8"); expect(E.contrast(pair(css, "text")[0], "#ffffff")).toBeGreaterThan(7);
  });
  test("a color of the page puts the report on a sheet, and without one it is all paper as today", () => { expect(parts(whole({ color: { page: "#223344" } })).css).toContain("--br-page:light-dark(#223344,"); expect(parts(whole()).css).not.toContain("--br-page"); });
  test("a color nobody chose stays the page's own", () => { const { css } = parts(whole({ corners: 4 })); expect(pair(css, "bg")).toEqual(["#ffffff", "#171a15"]); expect(pair(css, "text")).toEqual(["#161815", "#ecf0e8"]); });
  test("the header keeps its color in print, and slides their light paper on a dark screen", () => { expect(parts(whole()).css).toMatch(/@media print\{[\s\S]*\.br-bar\{position:static/); expect(styles(PAGES.slides!(full()))).toContain(":root{color-scheme:light;"); });
  test("slides and paper name their colors outright, since WebKit takes the dark one of two on a dark screen", () => {
    const deck = E.brandParts(whole({ color: { page: "#223344" } }), { slides: true, made: "" }).css; expect(deck).not.toContain("light-dark("); expect(deck).toContain("--bg:#ffffff"); expect(E.brandParts(whole({ color: { paper: "#101820" } }), { slides: true, made: "" }).css).toContain("--bg:#101820");
    const print = /@media print\{:root\{([^}]*)\}/.exec(parts(whole()).css)![1]!; for (const name of ["bg", "text", "muted", "line", "accent", "good", "br-ground"]) expect(print, name).toMatch(new RegExp(`--${name}:#[0-9a-f]{6}`)); expect(print).not.toContain("light-dark(");
  });
});

describe("the fonts", () => {
  test("the usual one is Inter, also beside a chosen one", () => { const { css } = parts(whole({ heading: "lora" }, { fonts: { heading: { name: "Lora", src: FONT } } })); expect(css).toMatch(/font-family:Lora,Georgia/); expect(css).toMatch(/font-family:Inter,/); expect(css.match(/@font-face/g)).toHaveLength(1); });
  test("one without its file falls back to a font every computer has", () => { const p = parts(whole({ heading: "lora" })); expect(p.css).toMatch(/font-family:Lora,Georgia,'Times New Roman',serif/); expect(p.css).not.toContain("@font-face"); expect(p.rule).not.toContain("font-src"); });
  test("the same one for both is carried once, and two files with one name stay apart", () => {
    const lora = { name: "Lora", src: FONT }, own = (x: string) => ({ name: "Acme", src: `data:font/woff2;base64,${x}` }); expect(parts(whole({ heading: "lora", text: "lora" }, { fonts: { heading: lora, text: lora } })).css.match(/@font-face/g)).toHaveLength(1);
    const { css } = parts(whole({ heading: "own", text: "own" }, { fonts: { heading: own("AAAA"), text: own("BBBB") } })); expect(css).toContain("font-family:'Acme'"); expect(css).toContain("font-family:'Acme 2'"); expect(css.match(/@font-face/g)).toHaveLength(2);
  });
});

describe("the order of the parts", () => {
  const at = (order: string[], page = "report") => { const html = body(PAGES[page]!(whole({ report: { order } }))); return (page === "report" ? ["in-five-lines", "findings", "by-age-and-other-groups", "visitors", "technical-checks", "questions-for-real-people", "how-this-was-made"] : ["The verdict", "Fix these first", "In their words", "Technical checks", "How this was made"]).map((id) => [id, html.indexOf(page === "report" ? `<section id="${id}"` : `<h2>${id}</h2>`)] as const).filter(([, n]) => n > -1).sort((a, b) => a[1] - b[1]).map(([id]) => id); };
  test("follows the team, in the report and in the slides", () => {
    const usual = at([]); expect(usual.slice(0, 2)).toEqual(["in-five-lines", "findings"]);
    const moved = at(["technical", "visitors", "findings", "compare", "groups", "overview", "questions"]); expect(moved.slice(0, 3)).toEqual(["technical-checks", "visitors", "findings"]); expect(moved.at(-1)).toBe("how-this-was-made"); expect([...moved].sort()).toEqual([...usual].sort());
    expect(at(["technical", "findings", "overview", "visitors"], "slides").slice(0, 2)).toEqual(["Technical checks", "Fix these first"]);
  });
  test("a name nobody knows is passed over, and a part that is left out stays at its place", () => {
    expect(at(["nonsense"])).toEqual(at([])); expect(at(["findings"])).toEqual(at([]));
    // The two change places. Groups and visitors, which it doesn't name, stay between them.
    expect(at(["technical", "nonsense", "findings"])).toEqual(["in-five-lines", "technical-checks", ...at([]).slice(2, 4), "findings", ...at([]).slice(5)]);
  });
  test("the contents beside a report follow it", () => { const nav = /<nav class=rf-toc[\s\S]*?<\/nav>/.exec(PAGES.report!(whole({ report: { order: ["technical", "overview", "findings"] } })))![0]; expect(nav.indexOf("#technical-checks")).toBeLessThan(nav.indexOf("#in-five-lines")); });
});

describe("in a browser's tab and in a message", () => {
  test("the icon and the preview picture are the team's", () => {
    const { meta } = parts(whole({}, { icon: "/r/abc/icon.png", preview: "https://reports.airly.example/abc/preview.png" }));
    expect(meta("A report")).toContain('<link rel="icon" href="/r/abc/icon.png">'); expect(meta("A report")).toContain('<meta property="og:image" content="https://reports.airly.example/abc/preview.png">'); expect(meta("A <report>")).toContain('content="A &lt;report&gt;"'); expect(meta("x")).toContain('<meta property="og:site_name" content="Airly &amp; Co">');
  });
  test("without an icon the browser is told there is none, so it shows nobody else's", () => { expect(parts(whole()).meta("x")).toBe('<link rel="icon" href="data:,">'); expect(E.brandParts(brand, { made: "" }).meta("x")).toBe(""); });
  test("the title says whose page it is", () => { for (const [name, make] of Object.entries(PAGES)) expect(/<title>([^<]*)/.exec(make(whole()))![1], name).toContain("Airly &amp; Co"); });
});

test("what a team wrote itself isn't sent for translation", () => {
  const texts = E.reportTexts(website, { brand: full() }); expect(texts).toContain("Findings"); for (const x of ["Hello Ann,", "here is what we found.", "Read the first part first.", "Book a call"]) expect(texts).not.toContain(x);
});

test("a logo for dark backgrounds is enough for a look of its own", () => {
  const brand = { company: "A", color: "#112233", website: "", footer: "", look: E.usualLook("#112233") }; expect(E.lookOn(brand)).toBeNull(); expect(E.lookOn({ ...brand, logos: { wide: "x", square: "x" } })).toBeNull(); expect(E.lookOn({ ...brand, logos: { wide: "x", wideDark: "y" } })).toEqual(brand.look);
});

test("a branded search check never says climbOS, whatever was found, and climbOS's own still does", () => {
  const work = { title: "Search check", url: "https://shop.example/", date: Date.UTC(2027, 0, 5), body: { pages: [], questions: null, closed: "The website turned the visit away.", do_first: "Let climbOS read the website, then check it again", why: "It said no.", next: ["Then ask climbOS again"], checks: [{ id: "words", part: "read", title: "Words without JavaScript", result: "fail", seen: "/ shows a cookie question. climbOS doesn’t answer it, so the page may have more.", do: "Let climbOS in", examples: [] }] } } as unknown as E.SearchWork;
  for (const b of [brand, full()]) { const html = E.searchHtml(work, { brand: b }); expect(html).not.toMatch(/climbos|claude/i); expect(html).toContain("Let Airly &amp; Co read the website"); }
  expect(E.searchHtml(work)).toContain("Let climbOS read the website");
});
test("the first slide keeps its logo, title and dial clear of a banner, with a long name and an ad", () => {
  const css = E.slidesHtml(website, { brand: whole({ header: "banner" }, { logos: { wide: png("wide"), banner: png("banner") } }) }); expect(css).toContain(".cover{justify-content:flex-start;padding-top:15.5%}"); expect(css).toContain("height:22%"); expect(css).toMatch(/\.cover h1\{[^}]*-webkit-line-clamp:2/);
});

test("a font that comes in two files stands on the page with both, each for its own weights", () => {
  const html = E.reportHtml(website, { brand: whole({ heading: "poppins", text: "lora" }, { fonts: { heading: { name: "Poppins", src: FONT, bold: "data:font/woff2;base64,Ym9sZA==" }, text: { name: "Lora", src: FONT } } }) });
  expect(html).toContain(`@font-face{font-family:'Poppins';font-weight:400 500;src:url(${FONT})}`); expect(html).toContain("@font-face{font-family:'Poppins';font-weight:600 700;src:url(data:font/woff2;base64,Ym9sZA==)}"); expect(html).toContain(`@font-face{font-family:'Lora';font-weight:400 700;src:url(${FONT})}`);
});
