// Judges what the browser measured on a few pages, without Claude.
import { one } from "./figures.ts";
import type { Check, CheckArea, CheckResult } from "./types.ts";

export type Link = { href: string; text: string; nav: boolean };
export type Measured = {
  url: string; title: string; lang: string; description: string; viewport: string; robots: string;
  h1: number; headings: number; images: number; noAlt: number; controls: number; unnamed: number; fields: number; unlabeled: number; textChecked: number; lowContrast: number; small: number; requests: number; insecure: number;
  overflow: number; bytes: number; ttfb: number; dom: number; load: number; fcp: number; skipped: boolean; ogTitle: boolean; canonical: boolean;
  noAltExamples: string[]; unnamedExamples: string[]; unlabeledExamples: string[]; contrastExamples: string[]; smallExamples: string[];
};

const RISKY = /log-?out|sign-?out|delete|remove|unsubscribe/i;

/** Menu links first, same site only, each page once. Never a link that could sign out or change something. */
export function pagesToVisit(links: Link[], home: string, limit: number): string[] {
  const plain = (u: URL) => u.hostname.replace(/^www\./, ""), key = (u: URL) => plain(u) + u.pathname.replace(/\/$/, "");
  const start = new URL(home), seen = new Set([key(start)]), out: string[] = [];
  for (const l of [...links.filter((x) => x.nav), ...links.filter((x) => !x.nav)]) {
    if (out.length >= limit) break;
    if (!URL.canParse(l.href) || RISKY.test(l.href) || /\.(pdf|zip|dmg|jpe?g|png|mp4|exe|pkg)$/i.test(l.href)) continue;
    const u = new URL(l.href);
    if (plain(u) !== plain(start) || u.search || seen.has(key(u))) continue;
    seen.add(key(u));
    out.push(l.href);
  }
  return out;
}
/** Up to 60 links to test, each once. */
export const linksToCheck = (links: Link[]) => [...new Set(links.map((l) => l.href.split("#")[0]!))].filter((h) => h && !RISKY.test(h) && URL.canParse(h)).slice(0, 60);

/** Sorts link answers. 0 means no answer. Many sites refuse automated requests, so those say nothing about the link itself. */
export function judgeLinks(answers: { url: string; status: number }[]) {
  const bad = (s: number) => s === 404 || s === 410 || s >= 500;
  return { tested: answers.length, broken: answers.filter((a) => bad(a.status)).map((a) => `${a.status}: ${a.url}`).sort(), unclear: answers.filter((a) => !bad(a.status) && (a.status === 0 || a.status >= 400)).length };
}

export function judge(desktop: Measured[], phone: Measured[], links: { tested: number; broken: string[]; unclear: number }, errors: string[]): Check[] {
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
  return out;
}
