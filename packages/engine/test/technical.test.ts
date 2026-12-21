import { expect, test } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as E from "../src/index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const x = (raw as any).checks as { desktop: E.Measured[]; phone: E.Measured[]; tested: number; broken: string[]; unclear: number; errors: string[] };
const links = { tested: x.tested, broken: x.broken, unclear: x.unclear };

test("robots.txt: the longest rule for every crawler wins", () => {
  const robots = "User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /private\nAllow: /private/open\nDisallow: /*.pdf$\n# a note\nDisallow:\n";
  expect(E.robotsAllow(robots, "/")).toBe(true);
  expect(E.robotsAllow(robots, "/private/x")).toBe(false);
  expect(E.robotsAllow(robots, "/private/open/page")).toBe(true);
  expect(E.robotsAllow(robots, "/files/a.pdf")).toBe(false);
  expect(E.robotsAllow(robots, "/files/a.pdf.html")).toBe(true);
  expect(E.robotsAllow("User-agent: *\nDisallow: /", "/pricing")).toBe(false);
  expect(E.robotsAllow(null, "/anything")).toBe(true);
  expect(E.robotsAllow("User-agent: Bingbot\nDisallow: /", "/a")).toBe(true);
});

test("a longer crawl skips pages already seen and ones robots.txt turns away", () => {
  const home = "https://shop.example/", l = (href: string, nav = false) => ({ href, text: "", nav });
  const all = [l("https://shop.example/a", true), l("https://shop.example/b"), l("https://shop.example/private/c"), l("http://shop.example/d"), l("https://other.example/e"), l("https://shop.example/a/")];
  expect(E.pagesToVisit(all, home, 10)).toEqual(["https://shop.example/a", "https://shop.example/b", "https://shop.example/private/c"]);
  expect(E.pagesToVisit(all, home, 10, ["https://shop.example/a"], (p) => !p.startsWith("/private"))).toEqual(["https://shop.example/b"]);
  expect(E.pagesOf(undefined)).toBe(5);
  expect(E.pagesOf(500)).toBe(E.MOST_PAGES);
  expect(E.pagesOf(0)).toBe(1);
});

test("a longer crawl stays on the same origin and reads nothing extra when robots.txt can't be read", () => {
  const home = "https://shop.example/", link = (href: string) => ({ href, text: "x", nav: true });
  const links = ["https://www.shop.example/a", "http://shop.example/b", "https://shop.example:8443/c", "https://shop.example.evil.test/d", "https://shop.example/e"].map(link);
  expect(E.pagesToVisit(links, home, 10)).toEqual(["https://www.shop.example/a", "https://shop.example/e"]);
  expect(E.pagesToVisit([link("https://shop.example:8443/x")], "https://shop.example:8443/", 10)).toEqual(["https://shop.example:8443/x"]);
  expect(E.sameSite("https://shop.example/a", "https://www.shop.example/")).toBe(true);
  expect(E.sameSite("https://shop.example/a", "https://other.example/")).toBe(false);
  expect(E.sameSite("https://shop.example/a", "http://shop.example/")).toBe(false);
  expect(E.sameSite("https://shop.example:444/a", "https://shop.example/")).toBe(false);
  // No answer, a server error or "too many requests": the site can't say, so no extra pages.
  for (const answer of [null, { status: 0, text: "" }, { status: 500, text: "" }, { status: 503, text: "" }, { status: 429, text: "" }]) expect(E.robotsRules(answer).extra).toBe(false);
  // Missing (4xx) allows everything; a file is followed; a page of HTML says nothing.
  expect(E.robotsRules({ status: 404, text: "" })).toMatchObject({ extra: true });
  expect(E.robotsRules({ status: 404, text: "" }).allowed("/a")).toBe(true);
  expect(E.robotsRules({ status: 200, text: "User-agent: *\nDisallow: /private" }).allowed("/private/x")).toBe(false);
  expect(E.robotsRules({ status: 200, text: "<html>Disallow: /</html>" }).allowed("/a")).toBe(true);
});

test("failed checks carry the elements behind them, and speed figures add ungraded checks", () => {
  const desktop = x.desktop.map((p, n) => (n === 0 ? { ...p, noAlt: Math.max(p.noAlt, 1), images: Math.max(p.images, 2), places: [{ check: "alt", selector: "main > img.hero", snippet: `<img src="/hero.jpg">` }] } : p));
  const before = E.judge(x.desktop, x.phone, links, x.errors);
  expect(before.some((c) => c.places)).toBe(false);
  expect(before.some((c) => c.id === "lcp" || c.id === "cls")).toBe(false);
  const speed: E.PageSpeed[] = [
    { url: "https://shop.example/", device: "desktop", load: 2, fcp: 1, lcp: 3.1, cls: null },
    { url: "https://shop.example/pricing", device: "phone", load: 3, fcp: 1.5, lcp: 1.2, cls: 0.3 },
  ];
  const checks = E.judge(desktop, x.phone, links, x.errors, speed), alt = checks.find((c) => c.id === "alt")!;
  expect(alt.result).not.toBe("pass");
  expect(alt.places).toEqual([{ page: desktop[0]!.url, selector: "main > img.hero", snippet: `<img src="/hero.jpg">` }]);
  expect(checks.find((c) => c.id === "lcp")).toMatchObject({ result: "warning", weight: 0, detail: "Slowest: 3.1 s on /. Good is 2.5 s or less." });
  expect(checks.find((c) => c.id === "cls")).toMatchObject({ result: "fail", weight: 0 });
  expect(E.technical({ pages: [], checks })).toBe(E.technical({ pages: [], checks: checks.filter((c) => c.id !== "lcp" && c.id !== "cls") }));
});

test("hints say what to change, with the element's own code where it helps", () => {
  expect(E.hintFor({ id: "viewport" })?.code).toContain("width=device-width");
  expect(E.hintFor({ id: "made-up" })).toBeNull();
  const place = { page: "https://shop.example/", selector: "nav > a:nth-of-type(2)", snippet: `<a href="/cart"><svg></svg></a>` };
  expect(E.placeFix("names", place)).toBe(`<a aria-label="What it does" href="/cart"><svg></svg></a>`);
  expect(E.placeFix("alt", { ...place, snippet: `<img src="/a.png">` })).toBe(`<img alt="Describe the picture" src="/a.png">`);
  expect(E.placeFix("targets", place)).toContain("nav > a:nth-of-type(2) {");
  expect(E.placeFix("alt", { ...place, snippet: "text" })).toBeNull();
});
