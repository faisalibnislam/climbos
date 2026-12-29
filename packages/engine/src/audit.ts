// Judges what the browser measured on a few pages, without Claude.
import { one } from "./figures.ts";
import type { Check, CheckArea, CheckResult, DeadLink, PageSpeed, Place } from "./types.ts";
import { cutUnits } from "./post.ts";

export type Link = { href: string; text: string; nav: boolean };
export type Measured = {
  url: string; title: string; lang: string; description: string; viewport: string; robots: string;
  h1: number; headings: number; images: number; noAlt: number; controls: number; unnamed: number; fields: number; unlabeled: number; textChecked: number; lowContrast: number; small: number; requests: number; insecure: number;
  overflow: number; bytes: number; ttfb: number; dom: number; load: number; fcp: number; skipped: boolean; ogTitle: boolean; canonical: boolean;
  noAltExamples: string[]; unnamedExamples: string[]; unlabeledExamples: string[]; contrastExamples: string[]; smallExamples: string[];
  /** Letters that can be seen, how many of them are under 12 pixels, links and menu words under 10, the smallest size and some of them. Missing from a page measured before 2026-12-29. */ letters?: number; tinyLetters?: number; tinyLabels?: number; tinyLeast?: number; tinyExamples?: string[];
  /** Elements behind the failed checks, by check id. Missing from older engines. */
  places?: { check: string; selector: string; snippet: string }[];
};
/** The most pages one test's checks look at. */
export const MOST_PAGES = 50;
/** Pages checked when a test doesn't say. */
export const USUAL_PAGES = 5;
/** The page count a setup asks for, kept between 1 and MOST_PAGES. */
export const pagesOf = (asked: number | undefined) => Math.min(MOST_PAGES, Math.max(1, Math.round(asked ?? USUAL_PAGES)));

const RISKY = /log-?out|sign-?out|delete|remove|unsubscribe/i;

/** A site's origin: scheme, host and port. "www." is the same site, as a visitor sees it. */
const plain = (u: URL) => `${u.protocol}//${u.hostname.replace(/^www\./, "")}:${u.port}`;
/** Whether two addresses are on the same site: same scheme, host (with or without "www.") and port. */
export const sameSite = (a: string, b: string) => URL.canParse(a) && URL.canParse(b) && plain(new URL(a)) === plain(new URL(b));

/** Menu links first, same site only, each page once. Never a link that could sign out or change something. */
export function pagesToVisit(links: Link[], home: string, limit: number, skip: Iterable<string> = [], allowed: (path: string) => boolean = () => true): string[] {
  const key = (u: URL) => plain(u) + u.pathname.replace(/\/$/, "");
  const start = new URL(home), seen = new Set([key(start), ...[...skip].filter((x) => URL.canParse(x)).map((x) => key(new URL(x)))]), out: string[] = [];
  for (const l of [...links.filter((x) => x.nav), ...links.filter((x) => !x.nav)]) {
    if (out.length >= limit) break;
    if (!URL.canParse(l.href) || RISKY.test(l.href) || /\.(pdf|zip|dmg|jpe?g|png|mp4|exe|pkg)$/i.test(l.href)) continue;
    const u = new URL(l.href);
    if (plain(u) !== plain(start) || u.search || seen.has(key(u)) || !allowed(u.pathname)) continue;
    seen.add(key(u));
    out.push(l.href);
  }
  return out;
}
/** Up to 60 links to test, each once. */
export const linksToCheck = (links: Link[]) => [...new Set(links.map((l) => l.href.split("#")[0]!))].filter((h) => h && !RISKY.test(h) && URL.canParse(h)).slice(0, 60);

const failed = (a: { url: string; status: number }, home?: string) => a.status === 404 || a.status === 410 || (!!home && a.status >= 500 && a.status < 600 && a.status !== 503 && sameSite(a.url, home));
/** The links that lead nowhere, each once, with what its button says and in how many places it is. The most met come first. */
export function deadLinks(links: Link[], answers: { url: string; status: number }[], home?: string): DeadLink[] {
  return answers.filter((a) => failed(a, home)).map(({ url, status }) => {
    const met = links.filter((l) => l.href.split("#")[0] === url);
    return { url, status, text: cutUnits(met.map((l) => l.text.replace(/\s+/g, " ").trim()).find(Boolean) ?? "", 60), count: met.length };
  }).sort((a, b) => b.count - a.count || (a.url < b.url ? -1 : 1));
}

/** Sorts link answers. 0 means no answer. Many sites refuse automated requests or answer them with an error of their own (LinkedIn 999, Amazon 503), so those say nothing about the link itself. A server error counts only on `home`, the tested site. */
export function judgeLinks(answers: { url: string; status: number }[], home?: string) {
  const bad = (a: { url: string; status: number }) => failed(a, home);
  return { tested: answers.length, broken: answers.filter(bad).map((a) => `${a.status}: ${a.url}`).sort(), unclear: answers.filter((a) => !bad(a) && (a.status === 0 || a.status >= 400)).length };
}

/**
 * What robots.txt lets a longer crawl read, from the server's answer. A file that is missing (4xx) allows everything.
 * A server error, a refusal for being too fast (429) or no answer at all means the site can't say: then the crawl
 * keeps to the usual pages a visitor reaches from the menu, and reads nothing extra.
 */
export function robotsRules(answer: { status: number; text: string } | null): { extra: boolean; allowed: (path: string) => boolean } {
  if (!answer || answer.status === 0 || answer.status === 429 || answer.status >= 500) return { extra: false, allowed: () => true };
  const words = answer.status === 200 && !/^\s*</.test(answer.text) ? answer.text : null;
  return { extra: true, allowed: (path) => robotsAllow(words, path) };
}

/**
 * Whether robots.txt lets any crawler ("*") read a path. The longest matching rule wins, and Allow wins a tie.
 * Supports * and $ in rules. Without a "*" group everything is allowed.
 */
export function robotsAllow(robots: string | null, path: string): boolean {
  if (!robots) return true;
  const rules: { allow: boolean; rule: string }[] = [];
  let agents: string[] = [], inRules = false;
  for (const line of robots.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z-]+)\s*:\s*(.*?)\s*(#.*)?$/.exec(line);
    if (!m) continue;
    const field = m[1]!.toLowerCase(), value = m[2]!;
    if (field === "user-agent") { if (inRules) { agents = []; inRules = false; } agents.push(value.toLowerCase()); continue; }
    if (field !== "allow" && field !== "disallow") continue;
    inRules = true;
    if (agents.includes("*") && value) rules.push({ allow: field === "allow", rule: value });
  }
  // A "$" ends a rule; any other one is an ordinary character.
  const matches = (rule: string) => { const end = rule.endsWith("$"), body = end ? rule.slice(0, -1) : rule; return new RegExp(`^${body.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}${end ? "$" : ""}`).test(path); };
  let best: { allow: boolean; rule: string } | null = null;
  for (const r of rules) if (matches(r.rule) && (!best || r.rule.length > best.rule.length || (r.rule.length === best.rule.length && r.allow))) best = r;
  return best?.allow ?? true;
}

/**
 * Speed of the page on screen, as the browser reports it. Returns { load, fcp, lcp, cls } in seconds (cls has no unit).
 * Largest paint and layout shift come from PerformanceObserver with buffered entries; null when this engine doesn't report them.
 */
export const speedScript = `const kinds = (window.PerformanceObserver && PerformanceObserver.supportedEntryTypes) || [];
const take = type => new Promise(done => { if (!kinds.includes(type)) return done(null); const got = []; try { const o = new PerformanceObserver(l => got.push(...l.getEntries())); o.observe({ type, buffered: true }); setTimeout(() => { got.push(...o.takeRecords()); o.disconnect(); done(got); }, 250); } catch (e) { done(null); } });
return Promise.all([take('largest-contentful-paint'), take('layout-shift')]).then(([paints, shifts]) => {
  const nav = performance.getEntriesByType('navigation')[0] || {}, first = performance.getEntriesByName('first-contentful-paint')[0];
  let cls = null;
  if (shifts) { let worst = 0, run = 0, start = 0, last = 0; for (const s of shifts) { if (s.hadRecentInput) continue; if (run && s.startTime - last < 1000 && s.startTime - start < 5000) run += s.value; else { run = s.value; start = s.startTime; } last = s.startTime; worst = Math.max(worst, run); } cls = Math.round(worst * 1000) / 1000; }
  const sec = v => v > 0 ? Math.round(v) / 1000 : null;
  return { load: sec(nav.loadEventEnd || 0), fcp: first ? sec(first.startTime) : null, lcp: paints && paints.length ? sec(paints[paints.length - 1].startTime) : null, cls };
});`;

/** Where each failed check was seen, from what the browser measured on each page. */
function placesOf(pages: Measured[], check: string): Place[] {
  return pages.flatMap((p) => (p.places ?? []).filter((x) => x.check === check).map((x) => ({ page: p.url, selector: x.selector, snippet: x.snippet }))).slice(0, 8);
}

export function judge(desktop: Measured[], phone: Measured[], links: { tested: number; broken: string[]; unclear: number }, errors: string[], speed: PageSpeed[] = []): Check[] {
  const out: Check[] = [], home = desktop[0]!, n = desktop.length, { broken, tested, unclear } = links;
  type Counts = "images" | "noAlt" | "controls" | "unnamed" | "fields" | "unlabeled" | "textChecked" | "lowContrast" | "insecure";
  const sum = (k: Counts) => desktop.reduce((t, p) => t + p[k], 0);
  const examples = (k: "noAltExamples" | "unnamedExamples" | "unlabeledExamples" | "contrastExamples") => [...new Set(desktop.flatMap((p) => p[k]))].slice(0, 6);
  const seconds = (v: number) => `${one(v)} s`;
  const add = (id: string, area: CheckArea, title: string, result: CheckResult, detail: string, weight: number, list: string[] = []) => out.push({ id, area, title, result, detail, examples: list, weight });
  const share = (id: string, area: CheckArea, title: string, bad: number, total: number, noun: string, list: string[], weight: number) =>
    add(id, area, title, total === 0 ? "notChecked" : bad === 0 ? "pass" : bad / total <= 0.05 ? "warning" : "fail", total === 0 ? "Nothing to check." : `${bad} of ${total} ${noun}.`, weight, bad === 0 ? [] : list);
  const pages = (id: string, area: CheckArea, title: string, bad: (p: Measured) => boolean, good: string, rest: string, weight = 1) => {
    const b = desktop.filter(bad);
    add(id, area, title, !b.length ? "pass" : b.length === n ? "fail" : "warning", b.length ? `${b.length} of ${n} ${rest}` : good, weight, b.slice(0, 6).map((p) => p.url));
  };
  const step = (v: number, good: number, fair: number): CheckResult => (v === 0 ? "notChecked" : v <= good ? "pass" : v <= fair ? "warning" : "fail"), silent = "The browser didn’t report it.";

  const slow = Math.max(...desktop.map((p) => p.load)), mb = home.bytes / 1_000_000;
  add("fcp", "speed", "First content appears", step(home.fcp, 1.8, 3), home.fcp === 0 ? silent : `${seconds(home.fcp)} on the home page. Good is 1.8 s or less.`, 3);
  add("load", "speed", "Pages finish loading", step(slow, 3, 6), slow === 0 ? silent : `Slowest page: ${seconds(slow)}.`, 2);
  add("ttfb", "speed", "Server response", step(home.ttfb, 0.8, 1.8), home.ttfb === 0 ? silent : `${seconds(home.ttfb)} on the home page. Good is 0.8 s or less.`, 1);
  add("weight", "speed", "Page weight", mb <= 2.5 ? "pass" : mb <= 5 ? "warning" : "fail", `At least ${one(mb)} MB in ${home.requests} requests on the home page. Some servers hide file sizes.`, 1);

  share("contrast", "accessibility", "Text contrast", sum("lowContrast"), sum("textChecked"), "text elements are too faint against a plain background", examples("contrastExamples"), 3);
  // Shown, not graded, like every check added later: a site that stayed the same keeps its grade. No rule names a smallest size. Under 12 pixels is hard to read for many, and under 10 for most, so what is counted here is said with its size.
  const sized = [...desktop, ...phone].filter((x) => x.letters), tiny = sized.reduce((t, x) => t + (x.tinyLetters ?? 0), 0), all = sized.reduce((t, x) => t + x.letters!, 0), least = Math.min(...sized.flatMap((x) => (x.tinyLeast ? [x.tinyLeast] : [])));
  if (sized.length) add("textSize", "accessibility", "Text size", !tiny ? "pass" : tiny / all > 0.1 || sized.some((x) => x.tinyLabels) ? "fail" : "warning",
    tiny ? `Some text is as small as ${least} pixels. Under 12 is hard to read for many people.` : "No text is under 12 pixels.", 0, [...new Set([...desktop, ...phone].flatMap((x) => x.tinyExamples ?? []))].sort((a, b) => parseFloat(a) - parseFloat(b)).slice(0, 8));
  share("alt", "accessibility", "Image descriptions", sum("noAlt"), sum("images"), "images have no alt attribute", examples("noAltExamples"), 2);
  share("names", "accessibility", "Named buttons and links", sum("unnamed"), sum("controls"), "buttons and links have no name for screen readers", examples("unnamedExamples"), 3);
  share("labels", "accessibility", "Form labels", sum("unlabeled"), sum("fields"), "form fields have no label", examples("unlabeledExamples"), 2);
  pages("lang", "accessibility", "Page language", (p) => !p.lang, "Every page names its language.", "pages don’t name their language.");
  pages("order", "accessibility", "Heading order", (p) => p.skipped, "Headings follow a clear order.", "pages skip a heading level.");

  add("broken", "links", "Broken links", tested === unclear ? "notChecked" : !broken.length ? "pass" : broken.length <= 1 ? "warning" : "fail",
    `${broken.length} broken of ${tested} tested.${unclear > 0 ? ` ${unclear} couldn’t be checked because the server refused or didn’t answer.` : ""}`, 3, broken.slice(0, 10));
  add("errors", "links", "Script errors", !errors.length ? "pass" : errors.length <= 2 ? "warning" : "fail", errors.length ? `${errors.length} different errors while loading in Safari’s engine.` : "No errors while loading.", 1, errors.slice(0, 6));

  const p = phone[0];
  if (p) {
    const fits = p.viewport.includes("width"), wide = phone.filter((x) => x.overflow > 4);
    add("viewport", "mobile", "Set up for phones", fits ? "pass" : "fail", fits ? "The page adapts to the screen width." : "No viewport setting, so phones show a tiny desktop page.", 3);
    add("overflow", "mobile", "Fits the screen", !wide.length ? "pass" : wide.length === phone.length ? "fail" : "warning", wide.length ? `${wide.length} of ${phone.length} pages are wider than a phone screen.` : "No page scrolls sideways.", 2, wide.slice(0, 6).map((x) => x.url));
    share("targets", "mobile", "Tap target size", phone.reduce((t, x) => t + x.small, 0), phone.reduce((t, x) => t + x.controls, 0), "buttons and links are smaller than 24 points", phone.flatMap((x) => x.smallExamples).slice(0, 6), 2);
  }
  pages("title", "search", "Page titles", (x) => !x.title, "Every page has a title.", "pages have no title.", 2);
  pages("description", "search", "Descriptions", (x) => !x.description, "Every page has a description.", "pages have no meta description.");
  pages("h1", "search", "Main heading", (x) => x.h1 === 0, "Every page has a main heading.", "pages have no visible main heading (h1).");
  pages("noindex", "search", "Open to search engines", (x) => x.robots.toLowerCase().includes("noindex"), "No page asks to be left out of search.", "pages ask search engines to leave them out.", 2);
  pages("share", "search", "Sharing preview", (x) => !x.ogTitle, "Links show a preview when shared.", "pages have no sharing title.", 0.5);
  pages("https", "security", "Secure connection", (x) => !x.url.startsWith("https:"), "Every page uses HTTPS.", "pages load without HTTPS.", 3);
  const insecure = sum("insecure");
  add("mixed", "security", "Secure files", home.url.startsWith("https:") ? (insecure === 0 ? "pass" : "fail") : "notChecked", insecure === 0 ? "No files load over an insecure connection." : `${insecure} files load over an insecure connection.`, 1);
  // Shown, never graded: Safari's engine reports largest paint, and layout shift only where it can.
  const at = (d: "desktop" | "phone", k: "lcp" | "cls") => speed.filter((x) => x.device === d && x[k] !== null).map((x) => ({ url: x.url, v: x[k]! }));
  const lcp = [...at("desktop", "lcp"), ...at("phone", "lcp")], cls = [...at("desktop", "cls"), ...at("phone", "cls")];
  if (lcp.length) { const worst = lcp.reduce((a, b) => (b.v > a.v ? b : a)); add("lcp", "speed", "Largest content appears", worst.v <= 2.5 ? "pass" : worst.v <= 4 ? "warning" : "fail", `Slowest: ${seconds(worst.v)} on ${new URL(worst.url).pathname}. Good is 2.5 s or less.`, 0, lcp.filter((x) => x.v > 2.5).slice(0, 6).map((x) => `${seconds(x.v)}: ${x.url}`)); }
  if (cls.length) { const worst = cls.reduce((a, b) => (b.v > a.v ? b : a)); add("cls", "speed", "Layout stays still", worst.v <= 0.1 ? "pass" : worst.v <= 0.25 ? "warning" : "fail", `Worst shift: ${worst.v.toFixed(2)} on ${new URL(worst.url).pathname}. Good is 0.1 or less.`, 0, cls.filter((x) => x.v > 0.1).slice(0, 6).map((x) => `${x.v.toFixed(2)}: ${x.url}`)); }
  for (const c of out) {
    if (c.result !== "fail" && c.result !== "warning") continue;
    const places = placesOf(c.id === "targets" ? phone : c.id === "textSize" ? [...desktop, ...phone] : desktop, c.id);
    if (places.length) c.places = places;
  }
  return out;
}
