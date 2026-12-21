import { describe, expect, it } from "vitest";
import { adPosition, adShown, SERP, type Device, type Persona, type Setup, type Subject } from "@climbos/engine";
import { bankResults, fitResults, REAL_BRANDS, resultsFor, scene, type Results, type Scene } from "./index.ts";
import BANK from "./results-bank.json" with { type: "json" };

const own = { host: "larkfield.example", business: "Larkfield Plumbing" };
const lines = (word: string, n: number) => Array.from({ length: n }, (_, i) => `${word} ${i + 1}`).join("\n");
const ad = (fields: Record<string, string> = {}, title = "emergency plumber"): Subject => ({
  type: "searchAd", title, files: [],
  fields: { headlines: lines("Headline", 15), descriptions: lines("Description", 4), sitelinks: lines("Link", 4), finalUrl: "https://www.larkfield.example/book?x=1", path1: "repairs", path2: "today", business: own.business, seed: "one", ...fields },
});
const setup = (subject: Subject) => ({ subject, personas: Array.from({ length: 10 }, (_, i) => ({ id: `V${i + 1}` }) as Persona) }) as Setup;
const draw = (subject = ad(), device: Device = "desktop", reader?: string): Scene => scene(subject, [], device, undefined, reader ? adShown(setup(subject), reader, device) : undefined);
const page = (s: Scene, path: string) => {
  const f = s.files.get(path);
  if (!f) throw new Error(`no page at ${path}`);
  expect(f.mime).toBe("text/html");
  return new TextDecoder().decode(f.bytes);
};
/** The four ads' own HTML, from the top. */
const ads = (html: string) => [...html.matchAll(/<article class="card ad[^"]*">.*?<\/article>/gs)].map((m) => m[0]);
const results = (html: string) => [...html.matchAll(/<article class="card res">.*?<\/article>/gs)].map((m) => m[0]);
const hrefs = (html: string) => [...html.matchAll(/ href="([^"]*)"/g)].map((m) => m[1]!);
const HOSTILE = ["<script>alert(1)</script>", `"><img src=x onerror=alert(1)>`, "Plain words"].join("\n");

const written = (over: Partial<Results> = {}): Results => ({
  ads: [1, 2, 3, 4].map((n) => ({ business: `Tarnwick ${n}`, host: `tarnwick${n}.com`, headline: `Pipes ${n} | Fast`, description: `We fix pipes ${n}.` })),
  organic: Array.from({ length: 9 }, (_, i) => ({ site: `Site ${i + 1}`, host: `site${i + 1}.net`, title: `Title ${i + 1}`, snippet: `Snippet ${i + 1}.` })),
  related: lines("related", 8).split("\n"),
  ...over,
});
const withAd = (over: Partial<Results["ads"][number]>) => written({ ads: written().ads.map((a, i) => (i === 1 ? { ...a, ...over } : a)) });
const withOrganic = (over: Partial<Results["organic"][number]>) => written({ organic: written().organic.map((a, i) => (i === 1 ? { ...a, ...over } : a)) });

describe("the results page", () => {
  it("shows four ads, one of them the tested one, and 8 other results", () => {
    for (const device of ["desktop", "phone"] as const) for (const seed of ["one", "two", "three", "four", "five"]) {
      const s = draw(ad({ seed }), device), all = ads(s.html);
      expect(all).toHaveLength(4);
      expect(s.html.match(/<span class="tag">Ad<\/span>/g)).toHaveLength(4);
      expect(all.findIndex((a) => a.includes(`class="card ad own"`))).toBe(adPosition(seed) - 1);
      const words = { headlines: ["A"], descriptions: ["B"], sitelinks: [] };
      for (const position of [1, 2, 3] as const) expect(ads(scene(ad({ seed }), [], device, undefined, { ...words, position }).html).findIndex((a) => a.includes(`ad own"`))).toBe(position - 1);
      expect(s.html.match(/class="card ad own"/g)).toHaveLength(1);
      expect(results(s.html)).toHaveLength(8);
      expect(s.read).toBe("/");
      expect(s.message).toBe(".own");
    }
  });
  it("labels and draws the tested ad exactly like its competitors", () => {
    // The same parts in the same order, from the built-in page or a written one without paths and links. Only the words and links differ.
    const shape = (a: string) => a.replace(" own", "").replace(/ href="[^"]*"/g, "").replace(/>[^<]+</g, (t) => `>${t.split(" › ").length}/${t.split(" | ").length}<`);
    for (const device of ["desktop", "phone"] as const) for (const over of [{}, { sitelinks: "Only one" }, { sitelinks: "", path1: "", path2: "" }, { path2: "" }] as Record<string, string>[]) for (const results of ["", JSON.stringify(written())]) {
      const s = draw(ad({ results, ...over }), device);
      expect(new Set(ads(s.html).map(shape)).size).toBe(1);
      for (const n of [1, 2, 3]) expect(ads(s.html).join("").includes(`href="${SERP.ad}${n}/site/1"`)).toBe(over.sitelinks !== "");
    }
    expect(draw().html.match(/<style>.*<\/style>/s)![0]).not.toContain("own");
  });
  it("never draws another ad thinner than the tested one", () => {
    const text = (a: string) => /<p [^>]*>([^<]*)<\/p>/.exec(a)![1]!;
    const thin = JSON.stringify(written({ ads: written().ads.map((a) => ({ ...a, headline: "Pipes" })) }));
    for (const results of ["", thin]) {
      const desktop = ads(draw(ad({ results })).html), phone = ads(draw(ad({ results }), "phone").html);
      for (const a of desktop) expect(a.match(/ \| /g)).toHaveLength(2);
      for (const a of phone) { expect(a.match(/ \| /g)).toHaveLength(1); expect(text(a).length).toBeLessThanOrEqual(90); }
      // Two sentences or more beside the tested ad's two descriptions, and never the same spare words in every ad.
      const others = desktop.filter((a) => !a.includes(`ad own"`));
      for (const a of others) expect(text(a).match(/[.!?](?= |$)/g)!.length).toBeGreaterThanOrEqual(2);
      expect(new Set(others.map(text)).size).toBe(3);
    }
  });
  it("shows the headlines it is given as one link, the address, the descriptions and the sitelinks", () => {
    const mine = (s: Scene) => ads(s.html).find((a) => a.includes(`ad own"`))!;
    const s = scene(ad(), [], "desktop", undefined, { headlines: ["A", "B", "C"], descriptions: ["D.", "E."], sitelinks: ["Prices", "Areas"], position: 2 });
    expect(mine(s)).toMatch(/<a href="\/ad\/own" dir="auto">A \| B \| C<\/a>/);
    expect(mine(s)).toContain("D. E.");
    expect(mine(s)).toContain("larkfield.example › repairs › today");
    expect(mine(s)).toMatch(/href="\/ad\/own\/site\/1"[^>]*>Prices</);
    expect(mine(s)).toMatch(/href="\/ad\/own\/site\/2"[^>]*>Areas</);
    expect(mine(s)).not.toContain("site/3");
    // With none given it draws the first combination, the one the engine names for the first person.
    for (const device of ["desktop", "phone"] as const) expect(draw(ad(), device).html).toBe(draw(ad(), device, "V1").html);
  });
  it("is the same every time, and only the tested ad changes from reader to reader", () => {
    const a = draw(ad(), "desktop", "V1"), again = draw(ad(), "desktop", "V1"), b = draw(ad(), "desktop", "V2");
    expect(again.html).toBe(a.html);
    expect([...again.files].map(([k, f]) => [k, page(again, k), f.name])).toEqual([...a.files].map(([k, f]) => [k, page(a, k), f.name]));
    expect(b.html).not.toBe(a.html);
    // The tested ad may also stand in another place, among the same others.
    const rest = (s: Scene) => [...ads(s.html).filter((x) => !x.includes(`ad own"`)), ...results(s.html)];
    expect(rest(b)).toEqual(rest(a));
  });
  it("links only to its own pages, and every one of them exists", () => {
    for (const device of ["desktop", "phone"] as const) {
      const s = draw(ad(), device), all = hrefs(s.html);
      expect(all.length).toBeGreaterThan(12);
      for (const h of all) {
        expect(h).toMatch(/^\/(?:ad\/|result\/|search)/);
        expect(s.files.has(new URL(h, "https://scene.climbos.invalid/").pathname)).toBe(true);
      }
      for (const path of s.files.keys()) expect(page(s, path)).toMatch(/<a [^>]*href="\/"[^>]*>Back to results<\/a>/);
    }
    expect(draw().html).toContain(`<form class="search" action="${SERP.search}" method="get" role="search">`);
  });
  it("says where each result would have gone", () => {
    const s = draw(), r = resultsFor(ad());
    for (const p of [SERP.own, `${SERP.sitelink}1`, `${SERP.sitelink}4`]) expect(page(s, p)).toContain("This ad opens larkfield.example. In this study it goes no further.");
    for (const p of [`${SERP.ad}2`, `${SERP.ad}2/site/1`, `${SERP.ad}2/site/4`]) expect(page(s, p)).toContain(`This ad opens ${r.ads[1]!.host}. In this study it goes no further.`);
    expect(page(s, `${SERP.result}8`)).toContain(`This result opens ${r.organic[7]!.host}. In this study it goes no further.`);
    expect(page(s, SERP.search)).toContain("This study has one results page.");
  });
  it("reads an address typed without https, and gets by without one", () => {
    expect(page(draw(ad({ finalUrl: "larkfield.example/book" })), SERP.own)).toContain("This ad opens larkfield.example.");
    expect(page(draw(ad({ finalUrl: "" })), SERP.own)).toContain("This ad opens the advertiser’s website.");
  });
  it("names no real search engine and loads nothing", () => {
    const s = draw();
    for (const html of [s.html, ...[...s.files.keys()].map((k) => page(s, k))]) {
      expect(html).not.toMatch(/\b(?:google|bing|yahoo|duckduckgo|sponsored)\b/i);
      expect(html).not.toMatch(/<(?:script|img|link|iframe|object|svg)\b|@import|url\(|https?:/i);
      for (const m of html.matchAll(/border-radius:(\d+)px/g)) expect(Number(m[1])).toBeLessThanOrEqual(12);
    }
  });
});

describe("text that misbehaves", () => {
  it("shows markup in every field as typed and runs none of it", () => {
    const bad = `"><img src=x onerror=alert(1)>`;
    const subject = ad({ headlines: HOSTILE, descriptions: HOSTILE, sitelinks: HOSTILE, path1: bad, path2: "</style><script>", business: bad, finalUrl: `https://x.example/${bad}` }, bad);
    for (const device of ["desktop", "phone"] as const) for (const reader of ["V1", "V2", "V3"]) {
      const s = draw(subject, device, reader);
      for (const html of [s.html, ...[...s.files.keys()].map((k) => page(s, k))]) {
        expect(html).not.toMatch(/<script/i);
        expect(html).not.toMatch(/<img/i);
        // The words may show, or sit in the search box's quotes, but are never an attribute.
        expect(html.replace(/"[^"]*"/g, `""`)).not.toMatch(/<[^>]*onerror\s*=/i);
        expect(html.match(/<\/style>/g)).toHaveLength(1);
      }
    }
    const all = ["V1", "V2", "V3"].map((r) => draw(subject, "desktop", r).html).join("");
    expect(all).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(all).toContain("&quot;&gt;&lt;img src=x onerror=alert(1)&gt;");
  });
  it("keeps a very long mixed search term inside its box", () => {
    const term = "🎉 אינסטלטור חירום emergency ".repeat(8).slice(0, 200);
    for (const device of ["desktop", "phone"] as const) {
      const html = draw(ad({}, term), device).html;
      expect(html).toMatch(/<input[^>]+dir="auto"/);
      const box = /\.search input\{([^}]*)\}/.exec(html)![1]!;
      expect(box).toContain("min-width:0");
      expect(box).toContain("text-overflow:ellipsis");
      if (device === "phone") for (const m of html.matchAll(/(?:^|[;{\s])(?:min-)?width:(\d+)px/g)) expect(Number(m[1])).toBeLessThanOrEqual(390);
    }
  });
  it("clips every card, so nothing in one can cover the search bar or another card", () => {
    const html = draw().html;
    expect(/\.card\{([^}]*)\}/.exec(html)![1]).toMatch(/overflow:hidden.*contain:paint/);
    // Each line of text is clipped too, so it can't cover its own card's "Ad" label.
    expect(html).toContain(".from b,.addr,.card h2,.card p,.links{overflow:hidden}");
  });
  it("survives half an emoji in a written result and in the term", () => {
    const r = JSON.stringify(written({ related: ["half \ud83c", "b"] }));
    expect(() => draw(ad({ results: r }))).not.toThrow();
    expect(() => draw(ad({}, "half \ud83c"))).not.toThrow();
  });
  it("puts a search term in the built-in results as typed, dollar signs and braces too", () => {
    const r = bankResults("$& {Term} shoes", "s", own);
    expect(JSON.stringify(r)).toContain("$& {Term} shoes");
  });
});

describe("a written results page", () => {
  it("is kept when it is right, cut to 3 ads, 8 results and 6 searches", () => {
    const r = fitResults(written(), own)!;
    expect([r.ads.length, r.organic.length, r.related.length]).toEqual([3, 8, 6]);
    expect(r.ads[0]).toEqual(written().ads[0]);
    expect(fitResults(JSON.parse(JSON.stringify(r)), own)).toEqual(r);
    expect(resultsFor(ad({ results: JSON.stringify(written()) }))).toEqual(r);
  });
  it("may give its ads an address path and links, cleaned and cut like the rest", () => {
    const r = fitResults(withAd({ path: ["<b>repairs</b>", " ", "p".repeat(40), "third"], links: ["<i>Prices</i>", "x".repeat(60), "", "C", "D", "E"] }), own)!;
    expect(r.ads[1]!.path).toEqual(["repairs", `${"p".repeat(14)}…`]);
    expect(r.ads[1]!.links).toEqual(["Prices", `${"x".repeat(24)}…`, "C", "D"]);
    expect(fitResults(r, own)).toEqual(r);
    for (const k of ["path", "links"]) expect(r.ads[0]).not.toHaveProperty(k);
    for (const bad of ["x", [1], null]) for (const k of ["path", "links"]) expect(fitResults(withAd({ [k]: bad as unknown as string[] }), own)).toBeNull();
    expect(fitResults(withAd({ links: ["Find us on eBay"] }), own)).toBeNull();
  });
  it("is refused when it is the wrong shape", () => {
    for (const raw of ["not json", null, 3, [], {}, written({ ads: written().ads.slice(0, 2) }), written({ organic: written().organic.slice(0, 5) }), withAd({ headline: 5 as unknown as string }), withOrganic({ snippet: undefined }), withAd({ headline: " <b></b> " }), { ...written(), related: "x" }, { ...written(), related: [1] }, { ...written(), ads: [null, null, null] }]) expect(fitResults(raw, own)).toBeNull();
  });
  it("is refused when it names the tested business or its website", () => {
    for (const host of ["larkfield.example", "shop.larkfield.example", "LARKFIELD.example"]) {
      expect(fitResults(withAd({ host }), own)).toBeNull();
      expect(fitResults(withOrganic({ host }), own)).toBeNull();
    }
    expect(fitResults(withAd({ host: "larkfield.example" }), { ...own, host: "www.larkfield.example" })).toBeNull();
    expect(fitResults(withAd({ business: "LARKFIELD plumbing" }), own)).toBeNull();
    expect(fitResults(written(), { host: "", business: "" })).not.toBeNull();
  });
  it("is refused when a rival sits on the tested website, even when the ad opens another part of it", () => {
    const results = JSON.stringify(withAd({ host: "shop.larkfield.example" })), fields = { results, business: "", finalUrl: "https://go.larkfield.example/offer" };
    const others = (over: Record<string, string>) => resultsFor(ad({ ...fields, ...over })).ads.map((a) => a.host);
    expect(others({ brand: "larkfield.example" })).not.toContain("shop.larkfield.example");
    expect(others({ brand: "", finalUrl: "https://larkfield.example" })).not.toContain("shop.larkfield.example");
    expect(others({ brand: "elsewhere.example" })).toContain("shop.larkfield.example");
  });
  it("is refused for a host that isn't one", () => {
    for (const host of ["localhost", "a b.com", "https://a.com", "a.com/x", "a..com", "аpple.com", `${"a".repeat(80)}.com`]) expect(fitResults(withAd({ host }), own)).toBeNull();
  });
  it("is refused for a well-known brand, unless the search itself names it", () => {
    for (const title of ["Best on Amazon", "best on amazon.", "A\u200bmazon deals"]) expect(fitResults(withOrganic({ title }), own)).toBeNull();
    expect(fitResults(withOrganic({ host: "amazon.com" }), own)).toBeNull();
    expect(fitResults(withOrganic({ title: "Pineapples and metal" }), own)).not.toBeNull();
    expect(fitResults(withOrganic({ title: "An Amazon seller guide" }), own, "amazon seller help")).not.toBeNull();
    expect(fitResults(withOrganic({ title: "Sell on eBay" }), own, "amazon seller help")).toBeNull();
    expect(resultsFor(ad({ results: JSON.stringify(withOrganic({ title: "An Amazon guide" })) }, "amazon help")).organic[1]!.title).toBe("An Amazon guide");
  });
  it("is refused for a brand that is also an ordinary word only when it is written as a name", () => {
    for (const title of ["Apple pie, slowly", "Move your team to Slack", "ask SLACK", "Pay with Stripe"]) expect(fitResults(withOrganic({ title }), own)).toBeNull();
    for (const title of ["An apple a day", "Cut the slack", "Write a meta description", "A stripe of paint", "No notion of time"]) expect(fitResults(withOrganic({ title }), own)).not.toBeNull();
    for (const host of ["apple.com", "www.slack.com"]) expect(fitResults(withAd({ host }), own)).toBeNull();
    expect(fitResults(withAd({ host: "apple-pie-notes.com" }), own)).not.toBeNull();
    expect(fitResults(withAd({ host: "slack.com" }), own, "slack alternatives")).not.toBeNull();
  });
  it("is refused for a brand's address written as one word", () => {
    for (const host of ["homedepot.com", "bestbuy.com", "googleplumbers.com", "my-ikea.com", "ebay.co.uk"]) expect(fitResults(withAd({ host }), own), host).toBeNull();
    for (const host of ["leedsplumbing.com", "metalroofs.com", "changingrooms.com", "bestbuyersguide.com", "canvasprints.com"]) expect(fitResults(withAd({ host }), own), host).not.toBeNull();
    expect(fitResults(withAd({ host: "homedepot.com" }), own, "home depot hours")).not.toBeNull();
  });
  it("is kept when a rival's address only ends in the same letters", () => {
    const air = { host: "air.com", business: "Air" };
    expect(fitResults(withAd({ host: "repair.com" }), air)).not.toBeNull();
    for (const host of ["air.com", "shop.air.com"]) expect(fitResults(withAd({ host }), air)).toBeNull();
  });
  it("loses tags, control characters and extra length", () => {
    const r = fitResults(withAd({ headline: "x".repeat(400), description: "One\u0000 \n\t <b>bold</b>\u202e word < > 5" }), own)!;
    expect([...r.ads[1]!.headline]).toHaveLength(90);
    expect(r.ads[1]!.description).toBe("One bold word 5");
    expect(fitResults(withOrganic({ snippet: "A <b>very</b> <a href='x'>good</a> one" }), own)!.organic[1]!.snippet).toBe("A very good one");
    const long = fitResults(written({ ads: written().ads.map((a) => ({ ...a, business: "word ".repeat(90), description: "word ".repeat(90) })), organic: written().organic.map((o) => ({ ...o, site: "word ".repeat(90), title: "word ".repeat(90), snippet: "word ".repeat(90) })), related: ["word ".repeat(90)] }), own)!;
    expect(long.ads[0]!.business.length).toBeLessThanOrEqual(25);
    expect(long.ads[0]!.description.length).toBeLessThanOrEqual(180);
    expect(long.organic[0]!.site.length).toBeLessThanOrEqual(25);
    expect(long.organic[0]!.title.length).toBeLessThanOrEqual(70);
    expect(long.organic[0]!.snippet.length).toBeLessThanOrEqual(200);
    expect(long.related[0]!.length).toBeLessThanOrEqual(60);
  });
  it("falls back to the built-in page when it can't be used", () => {
    for (const results of [`{"ads":[`, "", "null", JSON.stringify(written({ ads: [] }))]) expect(resultsFor(ad({ results }))).toEqual(bankResults("emergency plumber", "one", own));
  });
});

describe("the built-in results", () => {
  it("are 3 ads from 3 businesses, 8 results from 8 sites and some searches, within the limits", () => {
    for (let i = 0; i < 40; i++) for (const term of ["emergency plumber", "how do I choose accounting software for a very small bakery with two shops"]) {
      const r = bankResults(term, `s${i}`, own);
      expect(new Set(r.ads.map((a) => a.host)).size).toBe(3);
      expect(new Set(r.organic.map((o) => o.host)).size).toBe(8);
      expect(fitResults(r, own, term)).toEqual(r);
      expect(JSON.stringify(r)).not.toMatch(/\{term\}/i);
    }
  });
  it("use the search only as a label or in quotation marks", () => {
    for (const b of BANK.businesses) for (const a of b.ads) {
      expect(a.headline.split(" | ")).toHaveLength(3);
      expect(a.headline.split(" | ")).toContain("{Term}");
      expect(a.headline.split(" | ").slice(0, 2)).toContain("{Term}");
      expect(a.descriptions).toHaveLength(2);
      for (const d of a.descriptions) { expect(d).not.toMatch(/\{/); expect(d.length).toBeLessThanOrEqual(90); }
      expect(a.descriptions.join(" ").length).toBeGreaterThan(90);
      expect(b.links).toHaveLength(4);
      expect(b.path).toHaveLength(2);
    }
    for (const o of BANK.organic) { expect(o.title).toMatch(/^(?:\{Term\}|“\{term\}”): [^{]+$/); expect(o.snippet).not.toMatch(/\{/); }
    for (let i = 0; i < 40; i++) for (const a of bankResults("how do I choose accounting software for a bakery | two shops", `s${i}`, own).ads) { expect(a.headline.split(" | ")).toHaveLength(3); expect(a.headline).not.toMatch(/…$/); }
  });
  it("repeat the search without the mark it ends with", () => {
    for (const end of ["?", "!", ".", " ?!"]) for (let i = 0; i < 10; i++) {
      const { ads, organic } = bankResults(`how do I fix a leak${end}`, `s${i}`, own), plain = bankResults("how do I fix a leak", `s${i}`, own);
      expect({ ads, organic }).toEqual({ ads: plain.ads, organic: plain.organic });
    }
    expect(bankResults("???", "s", own).ads).toEqual(bankResults("", "s", own).ads);
  });

  it("suggest related searches without saying a word twice", () => {
    expect(bankResults("emergency plumber", "s", own).related).toEqual(["emergency plumber prices", "emergency plumber reviews", "emergency plumber near me"]);
    expect(bankResults("Plumber near me", "s", own).related).toEqual(["Plumber near me prices", "Plumber near me reviews"]);
    expect(bankResults("plumber price", "s", own).related).toEqual(["plumber price reviews", "plumber price near me"]);
    expect(bankResults("x".repeat(70), "s", own).related).toEqual([]);
    expect(bankResults("", "s", own).related).toEqual([]);
    // Nobody searches for a question with a word after its question mark.
    expect(bankResults("how do I fix a leak?", "s", own).related).toEqual([]);
  });
  it("differ from seed to seed", () => {
    expect(bankResults("x", "a", own)).toEqual(bankResults("x", "a", own));
    expect(new Set(Array.from({ length: 20 }, (_, i) => bankResults("x", `s${i}`, own).ads[0]!.business)).size).toBeGreaterThanOrEqual(6);
  });
  it("never include the tested business", () => {
    const mine = BANK.businesses[0]!, site = BANK.organic[0]!;
    for (let i = 0; i < 40; i++) {
      expect(bankResults("x", `s${i}`, { host: "other.example", business: mine.name.toUpperCase() }).ads.map((a) => a.business)).not.toContain(mine.name);
      expect(bankResults("x", `s${i}`, { host: mine.host, business: "" }).ads.map((a) => a.host)).not.toContain(mine.host);
      expect(bankResults("x", `s${i}`, { host: site.host, business: "" }).organic.map((a) => a.host)).not.toContain(site.host);
    }
  });
  it("come from 16 made-up businesses and 16 made-up sites, with no real brand, gender or income", () => {
    expect(BANK.businesses).toHaveLength(16);
    expect(BANK.organic).toHaveLength(16);
    for (const b of BANK.businesses) expect(b.ads).toHaveLength(2);
    expect(new Set([...BANK.businesses, ...BANK.organic].map((x) => x.host)).size).toBe(32);
    const all = JSON.stringify(BANK);
    for (const b of REAL_BRANDS) expect(all).not.toMatch(new RegExp(`\\b${b}\\b`, "i"));
    expect(all).not.toMatch(/larkfield/i);
    expect(all).not.toMatch(/\b(he|she|his|her|hers|him|himself|herself|man|woman|men|women|male|female|gender|income|salary|wage|wages|payroll)\b/i);
    expect(REAL_BRANDS.length).toBeGreaterThanOrEqual(75);
  });
});
