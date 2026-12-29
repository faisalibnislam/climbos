// Free checks on an email's own content: words, subject, links, unsubscribe and the sender. No network, no AI.
import type { Check, CheckArea, CheckResult } from "@climbos/engine";
import { tongueOf } from "@climbos/engine/tongue";
import { imagesOf, linksOf, preheaderOf, previewFrom, textOf } from "./html.ts";
import type { Email } from "./parse.ts";
import { spamWords } from "./words.ts";

type Type = "newsletter" | "coldEmail" | "pressRelease" | "sequence" | "productEmail" | "application" | "message" | "invitation";
const SHORTENERS = ["bit.ly", "tinyurl.com", "t.co", "ow.ly", "goo.gl", "rebrand.ly", "buff.ly", "is.gd", "cutt.ly", "shorturl.at", "lnkd.in"];
const FREE_MAIL = ["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "yahoo.com", "icloud.com", "aol.com", "proton.me", "gmx.com"];
const PRODUCT = new Set(["subjectLine", "linkCount", "shorteners", "linkText", "tracking"]);
/** The same goes for what one person writes to another: nobody signs off from it, and a free mailbox is where it comes from. */
const ONE_TO_ONE: readonly Type[] = ["productEmail", "application", "message", "invitation"];
const MAX_HTML_BYTES = 102 * 1024;
// The postal address is looked for in this much text; a longer email is read at its start and its end.
const MAX_ADDRESS_TEXT = 2 * 1024 * 1024;

const host = (u: string): string | null => {
  try { const h = new URL(u).hostname.toLowerCase().replace(/^www\./, ""); return h || null; } catch { return null; }
};
const isWeb = (u: string) => /^https?:\/\//i.test(u);
const underHost = (h: string, base: string) => h === base || h.endsWith("." + base);
// The part of a domain someone owns: the last two labels, three under a country code such as co.uk or or.jp.
export const registrable = (d: string) => {
  const l = d.split(".");
  const second = l.at(-1) === "jp" ? /^(?:co|com|org|net|gov|ac|edu|or|ne|ad|ed|go|gr|lg)$/ : /^(?:co|com|org|net|gov|ac|edu)$/;
  return l.length > 2 && l.at(-1)!.length === 2 && second.test(l.at(-2)!) ? l.slice(-3).join(".") : l.slice(-2).join(".");
};
const domainOf = (addr: string) => addr.slice(addr.lastIndexOf("@") + 1).toLowerCase();
const few = (xs: string[]) => [...new Set(xs)].slice(0, 5);

// Every link the reader could follow: from the HTML, or web addresses typed in a text email.
function allLinks(e: Email): { href: string; text: string }[] {
  if (e.html) return linksOf(e.html);
  return [...(e.text ?? "").matchAll(/https?:\/\/[^\s<>"')]+/gi)].slice(0, 500).map((m) => ({ href: m[0], text: m[0] }));
}
const bodyText = (e: Email) => (e.html ? textOf(e.html) : (e.text ?? "").replace(/\s+/g, " ").trim());

const WORDS = {
  unsub: /unsubscribe|opt[\s-]?out|manage\s+(?:your\s+)?(?:email\s+)?(?:preferences|subscriptions?)/i,
  replyNo: /\breply\s+(?:with\s+)?["“'‘]?(?:no|stop|unsubscribe)\b|\bsay\s+["“'‘]?(?:no|stop)\b/i,
  noReply: /^(?:no[-_.]?reply|do[-_.]?not[-_.]?reply|donotreply)(?:[+@])/i,
};
const ADDRESS: RegExp[] = [
  /\b\d{1,5}\s+(?:[\p{L}0-9.'-]+\s+){0,4}(?:street|st|avenue|ave|road|rd|boulevard|blvd|lane|ln|drive|dr|way|court|ct|place|pl|strasse|straße|str)\b/iu,
  /\bP\.?\s?O\.?\s+Box\s+\d+/i,
  /\b(?:A[LKZR]|C[AOT]|D[EC]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY])\s+\d{5}(?:-\d{4})?\b/,
  /\b[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}\b/,
  /\b[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z]\s?\d[ABCEGHJ-NPRSTV-Z]\d\b/,
  /(?:stra(?:ß|ss)e|str\.|weg|platz|allee)\s*\d{1,4}\s?[a-z]?,?\s+\d{5}\s+[A-ZÄÖÜ][a-zäöüß]{2,}/i,
  /(?:,\s*|\b[A-Z][a-z]{2,}\s+)(?:NSW|VIC|QLD|SA|WA|TAS|ACT|NT)\s+\d{4}\b/,
];
// Click-tracking redirects: a tracking host word or a tracking path segment.
const TRACK_HOST = /^(?:click|clicks|track|trk|tracking|email-?click|ct)\d*\./i;
const TRACK_PATH = /\/(?:click|track|trk|redirect|r)(?:\/|$)/i;
const tracks = (href: string) => { try { const u = new URL(href); return TRACK_HOST.test(u.hostname) || TRACK_PATH.test(u.pathname); } catch { return false; } };

/** A press release gets what a cold email gets, without the rules for bulk mail and the spam words: journalists ask for releases, and "free" is often the news. At worst it warns.
 * An email of a sequence gets what a newsletter gets, or a cold email when it arrives in a work inbox. A product email was asked for, so it gets only the checks of its subject line, links and tracking. */
export function contentChecks(email: Email, o: { type: Type; brand: string; /** Where a sequence arrives. Personal when it isn't said. */ inbox?: "personal" | "work" }): Check[] {
  const press = o.type === "pressRelease", cold = press || o.type === "coldEmail" || (o.type === "sequence" && o.inbox === "work");
  const pick = <T,>(n: T, c: T) => (cold ? c : n);
  const out: Check[] = [];
  const add = (id: string, area: CheckArea, title: string, weight: number, result: CheckResult, detail: string, examples: string[] = []) =>
    out.push({ id, area, title, result: press && result === "fail" ? "warning" : result, detail, examples: few(examples), weight });

  const html = email.html;
  const text = bodyText(email);
  const brand = o.brand.toLowerCase().replace(/^www\./, "");
  const links = allLinks(email);

  // spamWords
  if (!press) {
    const inSubject = spamWords(email.subject);
    const found = [...new Set([...inSubject, ...spamWords(text)])];
    // The list is English, so finding nothing says nothing of an email in another language.
    const foreign = ![null, "en"].includes(tongueOf(`${email.subject}\n${text}`));
    const r: CheckResult = found.length === 0 ? (foreign ? "notChecked" : "pass") : inSubject.length > 0 || found.length >= 3 ? "fail" : "warning";
    add("spamWords", "content", "Spam words", pick(2, 3), r,
      r === "notChecked" ? "climbOS knows these words in English only." : r === "pass" ? "No words that spam filters distrust." : inSubject.length ? "A spam word sits in the subject line." : `${found.length} word${found.length > 1 ? "s" : ""} that spam filters distrust.`, found);
  }

  // subjectLine
  {
    const s = email.subject.trim();
    const len = [...s].length;
    const letters = s.replace(/[^\p{L}]/gu, "");
    const shout = letters.length >= 2 && letters === letters.toUpperCase() && letters !== letters.toLowerCase();
    const marks = (s.match(/[!?]/g) ?? []).length;
    let r: CheckResult = "pass";
    let d = "The subject line is a good length.";
    if (!s) { r = "fail"; d = "The email has no subject line."; }
    else if (cold && !email.isReply && /^(?:re|fwd?)\s*:/i.test(s)) { r = "warning"; d = "The subject starts with Re: or Fwd:, but this email isn't a reply. Readers who notice may feel tricked."; }
    else if (len > 60) { r = "warning"; d = `The subject is ${len} characters; phones cut it off.`; }
    else if (shout) { r = "warning"; d = "The subject is all capitals."; }
    else if (marks >= 2) { r = "warning"; d = "The subject has two or more ! or ? marks."; }
    add("subjectLine", "content", "Subject line", 2, r, d, s && r !== "pass" ? [s.slice(0, 80)] : []);
  }

  // preview
  {
    const custom = email.preview && email.preview !== previewFrom(email.html, email.text) ? email.preview : "";
    const set = (custom || (html ? preheaderOf(html) : "")).trim();
    const n = [...set].length;
    let r: CheckResult = "pass";
    let d = "The preview text is set and a good length.";
    if (!set && email.source === "text") { r = "notChecked"; d = "You typed no preview text, so readers saw the start of the email."; }
    else if (!set) { r = "warning"; d = "No preview text is set, so inboxes show the start of the body."; }
    else if (/^\s*view\s+(?:in\s+browser|this\s+email)/i.test(set)) { r = "warning"; d = "The preview text wastes its space on a view-in-browser link."; }
    else if (n < 30 || n > 140) { r = "warning"; d = `The preview text is ${n} characters; 30 to 140 reads best.`; }
    add("preview", "content", "Preview text", 1, r, d, r !== "pass" && set ? [set.slice(0, 80)] : []);
  }

  // imageText
  {
    const pics = html ? imagesOf(html).filter((i) => !i.pixel).length : 0;
    const n = text.length;
    let r: CheckResult = "pass";
    let d = "There is enough text next to the pictures.";
    if (pics > 0 && n < 50) { r = "fail"; d = "The email is almost all picture. Blocked images leave it empty."; }
    else if (pics > 0 && n < 300) { r = "warning"; d = "There is little text beside the pictures."; }
    add("imageText", "content", "Text and pictures", pick(2, 1), r, d, pics > 0 && r !== "pass" ? [`${n} characters of text, ${pics} picture${pics > 1 ? "s" : ""}`] : []);
  }

  // plainText
  {
    let r: CheckResult;
    let d: string;
    if (email.source === "text") { r = "pass"; d = "A plain text version is there."; }
    else if (email.source === "html") { r = "notChecked"; d = "Upload the .eml to check this."; }
    else if (email.parts.text) { r = "pass"; d = "The email has a plain text part."; }
    else { r = "warning"; d = "The email has no plain text part. Some filters mark that as spam."; }
    add("plainText", "content", "Plain text version", pick(1, 2), r, d);
  }

  // size
  {
    const bytes = html ? new TextEncoder().encode(html).length : 0;
    const big = bytes > MAX_HTML_BYTES;
    add("size", "content", "Email size", 1, big ? "warning" : "pass",
      big ? `The HTML is ${Math.round(bytes / 1024)} KB. Gmail cuts emails over 102 KB.` : "The HTML is under Gmail's 102 KB limit.");
  }

  // darkMode and phoneLayout (newsletters)
  if (!cold) {
    if (!html) {
      add("darkMode", "content", "Dark mode", 0, "notChecked", "A text email has no styling to check.");
      add("phoneLayout", "content", "Phone layout", 0, "notChecked", "A text email has no layout to check.");
    } else {
      const dark = /prefers-color-scheme/i.test(html) || /<meta[^<>]+name\s*=\s*["']?(?:supported-)?color-scheme/i.test(html);
      add("darkMode", "content", "Dark mode", 0, dark ? "pass" : "warning", dark ? "The email says how it looks in dark mode." : "Nothing says how the email looks in dark mode.");
      const meta = /<meta[^<>]+name\s*=\s*["']?viewport/i.test(html);
      const media = /@media[^{]{0,200}width/i.test(html);
      const widths = [...html.matchAll(/(?<![-\w])width\s*[:=]\s*(?:["']\s*)?(\d{3,4})(?:px)?(?![\d%])/gi)].map((m) => Number(m[1]));
      const fixed = widths.filter((w) => w > 640);
      const ok = meta || media || fixed.length === 0;
      add("phoneLayout", "content", "Phone layout", 0, ok ? "pass" : "warning",
        ok ? "The layout can fit a phone screen." : "The layout has a fixed width over 640 px and no rule for small screens.", ok ? [] : [`width ${Math.max(...fixed)}px`]);
    }
  }

  // linkCount
  {
    const n = links.filter((l) => isWeb(l.href)).length;
    const r: CheckResult = cold ? (n <= 2 ? "pass" : n <= 4 ? "warning" : "fail") : n <= 40 ? "pass" : "warning";
    add("linkCount", "links", "Number of links", pick(1, 2), r, r === "pass" ? `${n} link${n === 1 ? "" : "s"}.` : `${n} links; ${press ? "a press release works best with one or two" : cold ? "cold email works best with one or two" : "more than 40 looks like a catalogue"}.`);
  }

  // shorteners
  {
    const hits = links.map((l) => host(l.href)).filter((h): h is string => !!h && SHORTENERS.some((s) => underHost(h, s)));
    add("shorteners", "links", "Link shorteners", pick(2, 3), hits.length ? (cold ? "fail" : "warning") : "pass",
      hits.length ? "Shortened links hide where they go, and filters distrust them." : "No link shorteners.", hits);
  }

  // linkText
  {
    const bad: string[] = [];
    for (const l of links) {
      if (!isWeb(l.href)) continue;
      const t = l.text.trim();
      if (!/^(?:https?:\/\/)?(?:[\p{L}0-9-]+\.)+[\p{L}]{2,}(?:[/?#]\S*)?$/u.test(t)) continue;
      const shown = host(/^https?:\/\//i.test(t) ? t : "http://" + t);
      const real = host(l.href);
      // A sending tool counts clicks by going through its own address first. The Tracking check says so.
      const counted = real && !(brand && underHost(real, brand)) && tracks(l.href);
      if (shown && real && !counted && !underHost(shown, real) && !underHost(real, shown)) bad.push(`${t} → ${real}`);
    }
    add("linkText", "links", "Link text matches the link", 3, bad.length ? "fail" : "pass",
      bad.length ? "A link shows one web address and goes to another. That is how phishing looks." : "No link shows a different address from where it goes.", bad);
  }

  // tracking
  {
    const pixels = html ? imagesOf(html).filter((i) => i.pixel).map((i) => i.src) : [];
    const redirects = links.filter((l) => {
      if (!isWeb(l.href)) return false;
      const own = host(l.href);
      if (own && brand && underHost(own, brand)) return false;
      return tracks(l.href);
    }).map((l) => host(l.href) ?? l.href);
    const any = pixels.length + redirects.length > 0;
    add("tracking", "privacy", "Tracking", pick(0, 2), any ? "warning" : "pass",
      !any ? "No tracking pixels or click-tracking redirects." : cold ? `Tracking pixels and redirects make ${press ? "a pitch" : "cold email"} more likely to land in spam.` : "The email tracks opens or clicks.",
      [...pixels.map((p) => `pixel: ${p}`), ...redirects.map((r) => `redirect: ${r}`)]);
  }

  // unsubscribe
  if (!press) {
    const found = WORDS.unsub.test(text) || links.some((l) => WORDS.unsub.test(l.href) || WORDS.unsub.test(l.text)) || (cold && WORDS.replyNo.test(text));
    // What was pasted or uploaded as a page hasn't been through the tool that sends it.
    const later = !cold && email.source !== "eml";
    add("unsubscribe", "rules", "Way to unsubscribe", pick(3, 1), found ? "pass" : later ? "notChecked" : cold ? "warning" : "fail",
      found ? "There is a way to unsubscribe." : later ? "None is in the text. Sending tools usually add it. Upload the .eml as it is sent to check." : cold ? "No line says how to stop getting these. A line such as \"reply no\" is enough." : "No unsubscribe link or line. Newsletters need one.");
  }

  // fromAddress
  {
    const a = email.fromAddress.trim();
    let r: CheckResult = "pass";
    let d = "A named sender on your own domain.";
    if (!a) { r = "notChecked"; d = "No From address to check."; }
    else {
      const dom = domainOf(a);
      if (!email.fromName.trim() && email.source !== "eml") { r = "notChecked"; d = "You gave no sender name, so readers saw the address."; }
      else if (!email.fromName.trim()) { r = "warning"; d = "The sender has no name."; }
      else if (WORDS.noReply.test(a)) { r = "warning"; d = "A no-reply address tells readers you won't listen."; }
      else if (brand && registrable(dom) !== registrable(brand)) { r = "warning"; d = `The address is on ${dom}, not ${brand}.`; }
    }
    add("fromAddress", "rules", "From address", pick(1, 2), r, d, a && r === "warning" ? [a] : []);
  }

  // freeMailbox (cold email)
  if (cold) {
    const a = email.fromAddress.trim();
    const free = a && FREE_MAIL.includes(domainOf(a));
    add("freeMailbox", "sending", "Free mailbox", 2, !a ? "notChecked" : free ? "warning" : "pass",
      !a ? "No From address to check." : free ? "Sent from a free mailbox. Business email from your own domain gets read more." : "Not sent from a free mailbox.", free ? [domainOf(a)] : []);
  }

  // address
  if (!press) {
    const half = MAX_ADDRESS_TEXT / 2;
    const where = text.length > MAX_ADDRESS_TEXT ? `${text.slice(0, half)}\n${text.slice(-half)}` : text;
    const hit = ADDRESS.some((re) => re.test(where));
    const later = !cold && email.source !== "eml";
    add("address", "rules", "Postal address", pick(2, 1), hit ? "pass" : later ? "notChecked" : "warning",
      hit ? "A postal address is in the email." : later ? "None is in the text. Sending tools usually add yours. Upload the .eml as it is sent to check." : "No postal address found. climbOS looks for common address patterns and can miss one.");
  }

  // listUnsubscribe
  if (!press) {
    const w = pick(3, 0);
    if (email.source !== "eml") add("listUnsubscribe", "rules", "List-Unsubscribe header", w, "notChecked", "Upload the .eml to check this.");
    else if (!email.listUnsubscribe && email.unsent && !cold) add("listUnsubscribe", "rules", "List-Unsubscribe header", w, "notChecked", "It was saved before it was sent. Sending tools add this header.");
    else if (!email.listUnsubscribe) {
      add("listUnsubscribe", "rules", "List-Unsubscribe header", w, cold ? "pass" : "fail",
        cold ? "No List-Unsubscribe header, which one-to-one email doesn't need." : "No List-Unsubscribe header. Gmail and Yahoo ask for one on bulk email.");
    } else {
      const addr = /<\s*(?:https:\/\/|mailto:)[^<>\s]+\s*>/i.test(email.listUnsubscribe);
      const one = /List-Unsubscribe\s*=\s*One-Click/i.test(email.listUnsubscribePost ?? "");
      add("listUnsubscribe", "rules", "List-Unsubscribe header", w, addr && one ? "pass" : "warning",
        addr && one ? "The header has an address and one-click unsubscribe." : !addr ? "The header has no https or mailto address." : "The header has no one-click unsubscribe (List-Unsubscribe-Post).");
    }
  }

  return ONE_TO_ONE.includes(o.type) ? out.filter((c) => PRODUCT.has(c.id)) : out;
}
