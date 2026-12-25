// More things a browser can measure on a site. All of them are shown and none is graded, so old and new grades still mean the same.
// The scripts run in the page; the judging runs here. Both apps use both.
import type { Check, CheckArea, CheckResult, Place, TrustSign } from "./types.ts";

/** What one page says about itself. */
export type Facts = {
  url: string; title: string; english: boolean; letters: number; jsonLd: string[]; trust: { id: TrustSign["id"]; example: string }[];
  fields: { label: string; type: string; mode: string; wants: "email" | "tel" | "number" | ""; fills: boolean; filled: boolean }[];
  emailForms: number; unchecked: number;
};
export type Extra = {
  facts: Facts[];
  /** Broken rules from axe-core, over all pages. */
  rules?: { id: string; impact: string; help: string; places: number; pages: number; /** axe's own tags; the WCAG criteria are among them. */ tags?: string[]; /** Three at most. */ examples?: Place[] }[]; rulesPassed?: number;
  /** A walk over the home page with the Tab key. */
  keys?: { stops: number; unseen: string[]; hidden: string[]; trapped: boolean };
  /** How much wider than the window the home page is at 400%, in pixels. */
  zoom?: number;
  /** What a wrong email address got as an answer, before anything was sent. */
  wrongEmail?: { page: string; answered: boolean; words: string } | null;
  cookies?: { before: string[]; banner: boolean; accept: string; reject: string; rejectSteps: number; after: string[] | null };
  raw?: { letters: number; headers: Record<string, string>; robots: string | null; /** Null when the site asks not to be visited there. */ sitemap: boolean | null };
  /** Google's figures from people who use Chrome, at the 75th percentile. `null`: not enough visits to publish. */
  real?: { lcp: number | null; inp: number | null; cls: number | null; whole: boolean } | null;
};

export const extraScripts = {
  facts: `const t = (document.body ? document.body.innerText : '').replace(/\\s+/g, ' '), out = [];
const hit = (id, re) => { const m = re.exec(t); if (m) { const a = Math.max(0, m.index - 10); out.push({id, example: m[0].trim().slice(0, 80)}); } };
hit('contact', /(\\(?\\+?\\d[\\d\\s().-]{7,}\\d)|([\\w.+-]+@[\\w-]+\\.[\\w.]+)|(\\d{1,5} [A-Z][\\w ]+ (Street|St|Road|Rd|Avenue|Ave|Lane|Ln|Boulevard|Blvd|Drive|Way)\\b)/);
hit('company', /([A-Z][\\w&.,' -]{1,40} (Inc|LLC|L\\.L\\.C|Ltd|Limited|GmbH|Corp|Corporation|PLC|Pty|B\\.V|S\\.A|S\\.L|501\\(c\\)\\(3\\))\\b)|((©|\\(c\\)|Copyright) ?(\\d{4})?[^.|]{2,40})/);
hit('prices', /([$€£¥₹] ?\\d[\\d.,]*)|(\\d[\\d.,]* ?(USD|EUR|GBP|€|kr|zł)\\b)/);
hit('returns', /[^.]{0,40}\\b(refund|money.back|free returns|returns? policy|return it|cancel (any|when|from|up|at)|free cancellation|cancell?ation)[^.]{0,40}/i);
const when = '(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\\\\.? (\\\\d{1,2},? )?20\\\\d\\\\d';
hit('reviews', new RegExp('[“"][^”"]{15,300}[”"][^“"]{0,80}' + when));
const ld = [];
for (const s of document.querySelectorAll('script[type="application/ld+json"]')) { try { const walk = v => { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') { if (v['@type']) ld.push(String(v['@type'])); if (v['@graph']) walk(v['@graph']); } }; walk(JSON.parse(s.textContent)); } catch (e) {} }
const seen = f => { const r = f.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
const fields = Array.from(document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=image]):not([type=checkbox]):not([type=radio]):not([type=search]):not([type=file]):not([type=password]),textarea')).filter(seen).slice(0, 40).map(f => {
  const label = (f.labels && f.labels[0] ? f.labels[0].innerText : f.getAttribute('aria-label') || f.placeholder || f.name || f.id || '').trim().slice(0, 60), about = (label + ' ' + f.name + ' ' + f.id + ' ' + f.autocomplete).toLowerCase();
  const wants = /e-?mail/.test(about) ? 'email' : /phone|mobile|\\btel\\b/.test(about) ? 'tel' : /\\b(amount|quantity|zip|postal code|how many|card number)\\b/.test(about) && !/uk|canada/.test(about) ? 'number' : '';
  return {label: label || 'A field without a name', type: f.type, mode: f.inputMode || '', wants, fills: /e-?mail|phone|\\bname\\b|address|city|zip|postal/.test(about), filled: !!f.autocomplete && f.autocomplete !== 'off' && f.autocomplete !== 'on'};
});
const mails = Array.from(document.querySelectorAll('input')).filter(f => seen(f) && (f.type === 'email' || /e-?mail/i.test(f.name + f.id + (f.placeholder || ''))));
return {url: location.href, title: document.title, english: /^en/i.test(document.documentElement.lang) || (t.match(/\\b(the|and|you|your|with|for)\\b/gi) || []).length > 12, letters: t.length, jsonLd: [...new Set(ld)], trust: out, fields, emailForms: mails.length, unchecked: mails.filter(f => f.type !== 'email' && !f.pattern).length};`,

  /** Remembers how everything that can take the focus looks without it. */
  beforeKeys: `const q = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[tabindex]:not([tabindex="-1"]),[contenteditable=true]';
const look = e => { const s = getComputedStyle(e); return [s.outlineStyle === 'none' ? '' : s.outlineWidth + s.outlineColor, s.boxShadow, s.borderColor, s.borderWidth, s.backgroundColor, s.color, s.textDecorationLine, s.transform].join('|'); };
window.__climbLooks = new WeakMap(); let n = 0;
for (const e of document.querySelectorAll(q)) { window.__climbLooks.set(e, look(e)); n++; }
if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
window.scrollTo(0, 0); return n;`,
  /** Where the focus is now and whether a person could tell. */
  atKey: `let e = document.activeElement;
while (e && e.shadowRoot && e.shadowRoot.activeElement) e = e.shadowRoot.activeElement;
if (!e || e === document.body || e === document.documentElement) return null;
const s = getComputedStyle(e), r = e.getBoundingClientRect(), before = window.__climbLooks && window.__climbLooks.get(e);
const now = [s.outlineStyle === 'none' ? '' : s.outlineWidth + s.outlineColor, s.boxShadow, s.borderColor, s.borderWidth, s.backgroundColor, s.color, s.textDecorationLine, s.transform].join('|');
const name = (e.getAttribute('aria-label') || e.innerText || e.value || e.name || e.tagName).trim().replace(/\\s+/g, ' ').slice(0, 60);
if (!e.__climbKey) e.__climbKey = String(Math.random());
const x = Math.min(Math.max(r.left + r.width / 2, 0), innerWidth - 1), y = r.top + r.height / 2, over = y >= 0 && y < innerHeight ? document.elementFromPoint(x, y) : null;
return {key: e.__climbKey, name, shows: before === undefined ? true : before !== now, hidden: r.width < 2 || r.height < 2 || y < 0 || y > innerHeight || (!!over && over !== e && !e.contains(over) && !over.contains(e) && getComputedStyle(over).position === 'fixed')};`,

  /** Text at 150%, measured once for each piece so nothing grows twice. */
  enlarge: `const all = [];
for (const e of document.querySelectorAll('body, body *')) { if (e.__climbGrown) continue; if (!Array.from(e.childNodes).some(n => n.nodeType === 3 && n.data.trim()) && !/^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName)) continue; all.push([e, parseFloat(getComputedStyle(e).fontSize)]); }
for (const [e, size] of all) { e.__climbGrown = true; e.style.setProperty('font-size', size * 1.5 + 'px', 'important'); }
return all.length;`,
  shows: `return (document.body ? document.body.innerText : '').replace(/\\s+/g, ' ').toLowerCase().includes(words.replace(/\\s+/g, ' ').trim().toLowerCase());`,

  width: `return Math.max(document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0) - innerWidth;`,
  /**
   * Puts a wrong address in the first email field and leaves it, as someone would who mistyped. Nothing is sent. Only words around the field or in an alert are an answer,
   * and never words that change by themselves, such as a line that types itself: those are found by watching for a moment first.
   */
  wrongEmail: `return (async () => {
const f = Array.from(document.querySelectorAll('input')).find(f => { const r = f.getBoundingClientRect(); return r.width > 0 && !f.disabled && !f.readOnly && (f.type === 'email' || /e-?mail/i.test(f.name + f.id + (f.placeholder || ''))); });
if (!f) return null;
let around = f.form; if (!around) { around = f; for (let n = 0; n < 4 && around.parentElement && around.parentElement !== document.body; n++) around = around.parentElement; }
const read = () => { const told = new Map(), named = ((f.getAttribute('aria-describedby') || '') + ' ' + (f.getAttribute('aria-errormessage') || '')).split(' ').map(id => id && document.getElementById(id)).filter(Boolean);
  for (const root of [around, ...named, ...document.querySelectorAll('[role=alert],[role=status],[aria-live]:not([aria-live=off])')]) for (const e of [root, ...root.querySelectorAll('*')]) {
    if (told.has(e) || /^(SCRIPT|STYLE|OPTION|TEXTAREA|NOSCRIPT)$/.test(e.tagName)) continue;
    const words = Array.from(e.childNodes).filter(n => n.nodeType === 3).map(n => n.data).join(' ').replace(/\\s+/g, ' ').trim();
    if (words && /\\p{L}{2}/u.test(words) && e.getClientRects().length) { const s = getComputedStyle(e); if (s.visibility !== 'hidden' && s.opacity !== '0') told.set(e, words); }
  } return told; };
const wait = ms => new Promise(r => setTimeout(r, ms)), first = read(), restless = new Set();
for (let n = 0; n < 3; n++) { await wait(250); const now = read(); for (const [e, words] of now) if (first.get(e) !== words) { restless.add(e); if (!first.has(e) && e.parentElement) restless.add(e.parentElement); } }
const before = read(), set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
f.focus(); set.call(f, 'sam.example.com'); f.dispatchEvent(new Event('input', {bubbles: true})); f.dispatchEvent(new Event('change', {bubbles: true})); f.blur(); f.dispatchEvent(new Event('focusout', {bubbles: true}));
await wait(700);
const words = [...read()].filter(([e, t]) => before.get(e) !== t && !restless.has(e) && !(e.parentElement && restless.has(e.parentElement) && e.parentElement !== around)).map(([, t]) => t).join(' ').slice(0, 120);
const builtIn = f.type === 'email' && !(f.form && f.form.noValidate) && !f.checkValidity(), marked = f.getAttribute('aria-invalid') === 'true';
set.call(f, ''); f.dispatchEvent(new Event('input', {bubbles: true})); f.dispatchEvent(new Event('change', {bubbles: true}));
return {answered: builtIn || marked || !!words, words: words || (builtIn ? f.validationMessage || 'The browser’s own message' : '')};
})()`,

  /** The cookie banner and its buttons. With `press`, presses the one that says no. */
  banner: `const near = Array.from(document.querySelectorAll('body *')).filter(e => { const s = getComputedStyle(e), r = e.getBoundingClientRect(); return (s.position === 'fixed' || s.position === 'sticky' || e.getAttribute('role') === 'dialog' || /cookie|consent/i.test(e.id + ' ' + (e.className && e.className.baseVal === undefined ? e.className : ''))) && r.width > 120 && r.height > 30 && r.top < innerHeight && s.visibility !== 'hidden' && /cookie|consent|tracking/i.test(e.innerText || ''); }).sort((a, b) => a.innerText.length - b.innerText.length);
let found = null;
for (const box of near) { const all = Array.from(box.querySelectorAll('button,a,[role=button],input[type=button],input[type=submit]')).filter(b => b.getBoundingClientRect().width > 0); const say = b => (b.innerText || b.value || b.getAttribute('aria-label') || '').trim();
  const accept = all.find(b => /^(accept|allow|agree|ok|okay|got it|i agree|yes)/i.test(say(b))), reject = all.find(b => /reject|decline|refuse|deny|only (necessary|essential)|(necessary|essential) only|without accepting|no,? thanks|disagree/i.test(say(b)));
  if (accept || reject) { const size = b => { if (!b) return 0; const r = b.getBoundingClientRect(); return r.width * r.height; }; found = {accept: accept ? say(accept).slice(0, 40) : '', reject: reject ? say(reject).slice(0, 40) : '', smaller: !!accept && !!reject && size(reject) < size(accept) * 0.5}; if (press && reject) reject.click(); break; } }
return found ? Object.assign({banner: true}, found) : {banner: near.length > 0, accept: '', reject: '', smaller: false};`,
} as const;

/** Rules that climbOS already measures itself, so a page isn't told the same thing twice. */
export const ruledElsewhere = ["color-contrast", "image-alt", "link-name", "button-name", "label", "html-has-lang", "heading-order", "target-size", "page-has-heading-one", "document-title"];
/** Cookies that follow people between websites or measure them, by the names their makers publish. */
const TRACKERS: [RegExp, string][] = [[/^_ga|^_gid|^_gat/, "Google Analytics"], [/^_gcl|^IDE$|^test_cookie$|^NID$/, "Google Ads"], [/^_fbp$|^_fbc$|^fr$/, "Meta"], [/^_hj/, "Hotjar"], [/^_clck$|^_clsk$|^MUID$/, "Microsoft Clarity"], [/^hubspotutk$|^__hs/, "HubSpot"], [/^_tt|^ttwid/, "TikTok"], [/^li_|^bcookie$|^lidc$/, "LinkedIn"], [/^_pin_|^_pinterest/, "Pinterest"], [/^ajs_/, "Segment"], [/^mp_/, "Mixpanel"], [/^amp_/i, "Amplitude"], [/^_uet/, "Microsoft Ads"], [/^_scid|^sc_at/, "Snapchat"]];
const trackers = (names: string[]) => [...new Set(names.flatMap((n) => TRACKERS.find(([re]) => re.test(n))?.[1] ?? []))].sort();

/** Who a robots.txt turns away from the whole site. */
export function turnedAway(robots: string, agents: string[]): string[] {
  const groups: { who: string[]; rules: [boolean, string][] }[] = [];
  let open = false;
  for (const line of robots.split(/\r?\n/)) {
    const m = /^\s*(user-agent|allow|disallow)\s*:\s*([^#]*)/i.exec(line);
    if (!m) continue;
    const key = m[1]!.toLowerCase(), value = m[2]!.trim();
    if (key === "user-agent") { if (open) groups.at(-1)!.who.push(value.toLowerCase()); else groups.push({ who: [value.toLowerCase()], rules: [] }); open = true; }
    else { open = false; if (value) groups.at(-1)?.rules.push([key === "allow", value]); }
  }
  return agents.filter((a) => {
    const mine = groups.filter((g) => g.who.includes(a.toLowerCase())), rules = (mine.length ? mine : groups.filter((g) => g.who.includes("*"))).flatMap((g) => g.rules);
    return rules.some(([allow, path]) => !allow && /^\/\*?$/.test(path)) && !rules.some(([allow, path]) => allow && /^\/\$?\*?$/.test(path));
  });
}

const list = (all: string[]) => (all.length < 2 ? (all[0] ?? "") : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`);
const some = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
export function extraChecks(x: Extra): Check[] {
  const out: Check[] = [], add = (id: string, area: CheckArea, title: string, result: CheckResult, detail: string, examples: string[] = []) => out.push({ id, area, title, result, detail, examples: examples.slice(0, 10), weight: 0 });
  if (x.rules) {
    const bad = x.rules.filter((r) => r.impact === "critical" || r.impact === "serious");
    add("axe", "accessibility", "Other accessibility rules", !x.rules.length ? "pass" : bad.length ? "fail" : "warning", `${x.rules.length ? `${some(x.rules.length, "rule")} broken.` : `None broken of the ${x.rulesPassed ?? 0} rules that apply.`} Automated checks find some barriers, not all.`, x.rules.map((r) => `${r.help}: ${some(r.places, "place")} on ${some(r.pages, "page")}`));
  }
  if (x.keys) {
    const { stops, unseen, hidden, trapped } = x.keys;
    add("keys", "accessibility", "Using it without a mouse", !stops ? "notChecked" : trapped ? "fail" : unseen.length > stops / 4 ? "fail" : unseen.length || hidden.length ? "warning" : "pass",
      !stops ? "Nothing on the home page took the focus." : trapped ? `After ${stops} presses of Tab the focus went around in one part of the page and never left it.` : unseen.length || hidden.length ? `${unseen.length ? `${unseen.length} of ${stops} stops don’t show where you are.` : ""}${hidden.length ? ` ${hidden.length} can’t be seen on the screen when the focus is there.` : ""}`.trim() : `All ${stops} stops on the home page show where you are.`, [...unseen.map((n) => `No visible focus: ${n}`), ...hidden.map((n) => `Out of sight: ${n}`)]);
  }
  if (x.zoom !== undefined) add("zoom", "accessibility", "Zoomed to 400%", x.zoom <= 4 ? "pass" : "warning", x.zoom <= 4 ? "The home page fits without scrolling sideways." : `The home page is ${x.zoom} pixels wider than the window, so people who zoom in have to scroll sideways.`);

  const fields = x.facts.flatMap((f) => f.fields.map((g) => ({ ...g, page: f.title || f.url })));
  if (fields.length) {
    const wrong = fields.filter((f) => f.wants && !(f.type === f.wants || f.mode === f.wants || (f.wants === "number" && /numeric|decimal/.test(f.mode)))), fill = fields.filter((f) => f.fills && !f.filled);
    add("keyboards", "forms", "The right phone keyboard", wrong.length ? "warning" : "pass", wrong.length ? `${wrong.length} of ${some(fields.length, "field")} bring up the ordinary keyboard where an email, phone or number one fits.` : `Checked ${some(fields.length, "field")}.`, wrong.map((f) => `${f.label}, on ${f.page}`));
    add("autofill", "forms", "Filling in by itself", fill.length ? "warning" : "pass", fill.length ? `${some(fill.length, "field")} for a name, address, phone or email ${fill.length === 1 ? "doesn’t" : "don’t"} tell the browser what to fill in.` : "Fields for personal details tell the browser what to fill in.", fill.map((f) => `${f.label}, on ${f.page}`));
  }
  if (x.wrongEmail) add("email", "forms", "A mistyped email address", x.wrongEmail.answered ? "pass" : "warning", `${x.wrongEmail.answered ? `The form on ${x.wrongEmail.page} notices it${x.wrongEmail.words ? `: “${x.wrongEmail.words}”` : "."}` : `The form on ${x.wrongEmail.page} says nothing about it before sending.`} Errors after sending were not tested.`);

  if (x.cookies) {
    const c = x.cookies, early = trackers(c.before), after = c.after && trackers(c.after);
    add("cookies", "privacy", "Cookies before a choice", early.length ? "warning" : "pass", early.length ? `${some(c.before.length, "cookie")} set before anyone chose, with ones from ${list(early)}.${c.banner ? "" : " No cookie banner was seen."}` : c.before.length ? `${some(c.before.length, "cookie")} set before anyone chose. None is from an advertising or measuring service on our list.` : "None were set.", c.before);
    if (c.banner && (c.accept || c.reject)) add("reject", "privacy", "Saying no to cookies", c.reject ? (c.rejectSteps > 0 ? "warning" : "pass") : "warning", c.reject ? (c.rejectSteps > 0 ? `“${c.reject}” is there, but much smaller than “${c.accept}”.` : `“${c.reject}” is as easy to find as “${c.accept || "the other button"}”.`) : `The banner offers “${c.accept}” and no button that says no.`);
    if (after) add("rejected", "privacy", "After saying no", after.length ? "warning" : "pass", after.length ? `After “${c.reject}”, the page still had cookies from ${list(after)}.` : `After “${c.reject}”, no advertising or measuring cookies were left.`);
  }

  const home = x.facts[0];
  if (x.raw && home) {
    const r = x.raw, part = home.letters ? r.letters / home.letters : 1, h = (k: string) => r.headers[k];
    add("scripts", "search", "Text without JavaScript", part >= 0.6 ? "pass" : part >= 0.2 ? "warning" : "fail", part >= 0.6 ? "The home page’s text is there before any script runs." : `About ${Math.round(part * 100)}% of the home page’s text is there before scripts run. Some search engines and AI assistants read only that.`);
    const away = r.robots === null ? [] : turnedAway(r.robots, ["Googlebot", "Bingbot"]), ai = r.robots === null ? [] : turnedAway(r.robots, ["GPTBot", "ClaudeBot", "PerplexityBot", "Google-Extended"]);
    add("robots", "search", "Rules for search engines", away.length ? "fail" : "pass", r.robots === null ? "There is no robots.txt, so every crawler may read the site." : `${away.length ? `robots.txt turns away ${list(away)}.` : "robots.txt lets Google and Bing read the site."}${ai.length ? ` It turns away ${list(ai)}, which may be on purpose.` : " It doesn’t turn AI crawlers away."}`);
    if (r.sitemap !== null) add("sitemap", "search", "Sitemap", r.sitemap ? "pass" : "warning", r.sitemap ? "Found." : "None at the usual address, and robots.txt names none.");
    const types = [...new Set(x.facts.flatMap((f) => f.jsonLd))];
    add("data", "search", "Structured data", types.length ? "pass" : "warning", types.length ? `Found: ${list(types.slice(0, 6))}.` : "None found. It helps search engines show prices, opening times and ratings.");
    const missing = ([["strict-transport-security", "Always use HTTPS (Strict-Transport-Security)"], ["content-security-policy", "Which scripts may run (Content-Security-Policy)"], ["x-content-type-options", "Don’t guess file types (X-Content-Type-Options)"], ["referrer-policy", "What other sites learn about your visitors (Referrer-Policy)"]] as const).filter(([k]) => !h(k)).map(([, t]): string => t);
    if (!h("x-frame-options") && !/frame-ancestors/.test(h("content-security-policy") ?? "")) missing.push("Who may show the site inside theirs (X-Frame-Options)");
    add("headers", "security", "Security settings the server sends", missing.length >= 4 ? "warning" : "pass", `${5 - missing.length} of 5 found. This is information, not a security audit.`, missing.map((m) => `Not set: ${m}`));
  }
  if (x.real !== undefined) {
    const r = x.real, of = (v: number | null | undefined, good: number) => v == null || v <= good;
    if (!r || (r.lcp === null && r.inp === null && r.cls === null)) add("real", "speed", "Speed for real visitors", "notChecked", "Not enough public data. Google publishes figures only for busier sites.");
    else add("real", "speed", "Speed for real visitors", of(r.lcp, 2.5) && of(r.inp, 0.2) && of(r.cls, 0.1) ? "pass" : of(r.lcp, 4) && of(r.inp, 0.5) && of(r.cls, 0.25) ? "warning" : "fail",
      `Three in four Chrome visitors ${r.whole ? "to the whole site" : "to this page"} over 28 days had: ${list([r.lcp !== null ? `the main content in ${r.lcp.toFixed(1)} s or less (good is 2.5 s)` : "", r.inp !== null ? `an answer to a press within ${Math.round(r.inp * 1000)} ms (good is 200 ms)` : "", r.cls !== null ? `a layout shift of ${r.cls.toFixed(2)} or less (good is 0.10)` : ""].filter(Boolean))}. From Google’s Chrome UX Report.`);
  }
  return out;
}
/** Reasons to trust the site, and the first page each was seen on. Null when the pages aren't in English, which is all the search knows. */
export function trustSigns(facts: Facts[]): TrustSign[] | undefined {
  if (!facts.length || !facts.some((f) => f.english)) return undefined;
  return (["contact", "company", "prices", "returns", "reviews"] as const).map((id) => { for (const f of facts) { const t = f.trust.find((x) => x.id === id); if (t) return { id, page: f.title || f.url, example: t.example }; } return { id, page: "", example: "" }; });
}
