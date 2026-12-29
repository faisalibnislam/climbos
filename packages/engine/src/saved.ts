// A saved copy of a website: the Mac app keeps up to 25 pages of it as they look, and visitors go through those, when the website itself lets neither climbOS's server nor many visitors in.
// Nothing a script does works in it. So code, and not only the prompt, sees to it that no missing part is ever held against the website.
import { pagesToVisit, sameSite, type Link } from "./audit.ts";
import type { Analysis, Check, CopiedSite, Finding, Run, Setup, Step, Visit } from "./types.ts";

/** The most pages of a copy, the fewest worth testing, how many addresses a person may ask for, and the most bytes of it all. */
export const MOST_COPIED = 25, LEAST_COPIED = 3, MOST_WANTED = 5, MOST_COPY_BYTES = 60_000_000;

/** What the first copies called a link that only a script answers. It names climbOS, also in a report that says somebody else made it. */
export const NOTHING_ONCE = "#climbos-nothing-here";
/** The test without that name in what was measured, where the end of a piece of HTML may be cut off. Any other test comes back as it is. */
export function withoutOldName(run: Run): Run {
  if (!run.setup.copy || !run.audit) return run;
  const said = JSON.stringify(run.audit), clean = said.replaceAll(/#climbos-nothing-here|(?<=\\")#climbos[a-z-]*(?=…?"[\]},])/g, "#");
  return clean === said ? run : { ...run, audit: JSON.parse(clean) as Run["audit"] };
}

// Which pages, and which of them a link leads to

/** What only says where a visit came from. */
const TRACKING = /^(utm_.*|gclid|gbraid|wbraid|fbclid|msclkid|dclid|twclid|ttclid|yclid|igshid|mc_cid|mc_eid|_ga|_gl|_hs.*|srsltid|ref|ref_src|source|campaign)$/i;
/** What only chooses something on the same page, such as a color of the same mug. */
const CHOICE = /^(variant|variation|colou?r|size|sku|option|qty|quantity|currency)$/i;
/** The name of a page, whichever of its addresses a link uses: www or not, http or https, with or without a slash at the end or what a newsletter added. An app that keeps its pages behind a # has a name for each. Null for what isn't a web page. */
function named(url: string, loose = false): string | null {
  if (!URL.canParse(url)) return null;
  const u = new URL(url);
  if (!/^https?:$/.test(u.protocol)) return null;
  const asked = [...u.searchParams].filter(([k]) => !TRACKING.test(k) && !(loose && CHOICE.test(k))).sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join("&");
  let path = u.pathname;
  try { path = decodeURIComponent(path); } catch { /* as it is written */ }
  return `${u.hostname.replace(/^www\./, "")}:${u.port}${path.replace(/\/(index|default)\.(html?|php|aspx?)$/i, "/").replace(/\/+$/, "")}${asked && `?${asked}`}${/^#!?\//.test(u.hash) ? u.hash.replace(/\/+$/, "") : ""}`;
}
/** Finds the page an address leads to, by its number. `pages` holds the addresses of each: its own first, then those it was sent on from. */
export function pageFinder(pages: readonly (readonly string[])[]): (url: string) => number | null {
  const known = new Map<string, number>();
  for (const loose of [false, true]) pages.forEach((all, n) => { for (const url of all) { const name = named(url, loose); if (name !== null && !known.has(name)) known.set(name, n); } });
  return (url) => { const own = named(url), near = named(url, true); return (own !== null ? known.get(own) : undefined) ?? (near !== null ? known.get(near) : undefined) ?? null; };
}
/** Pages that would only show what a copy doesn't have. */
const POINTLESS = /\/(cart|basket|bag|checkout|log-?in|sign-?in|sign-?up|register|account|my-?account|search|wishlist|password)(\/|\.|$)/i;
/** The next page to keep: what the menu names first, then products, articles and the rest, in the order every check of a website goes. Pages that only their query tells apart come once there is nothing else. */
export function nextToCopy(links: readonly Link[], home: string, kept: readonly string[], allowed: (path: string) => boolean = () => true): string | null {
  const at = pageFinder(kept.map((url) => [url])), fit = links.filter((l) => URL.canParse(l.href) && sameSite(l.href, home) && !POINTLESS.test(new URL(l.href).pathname) && at(l.href) === null);
  // What a newsletter added to an address makes no other page of it.
  const plain = fit.map((l) => { const u = new URL(l.href); return [...u.searchParams.keys()].every((k) => TRACKING.test(k)) ? { ...l, href: u.origin + u.pathname } : l; }), next = pagesToVisit(plain, home, 1, kept, allowed)[0];
  if (next) return fit[plain.findIndex((l) => l.href === next)]!.href;
  return [...fit.filter((l) => l.nav), ...fit].find((l) => { const u = new URL(l.href); return Boolean(u.search) && allowed(u.pathname) && !/log-?out|sign-?out|delete|remove|unsubscribe|add-?to-?cart|\.(pdf|zip|jpe?g|png|mp4)$/i.test(l.href); })?.href ?? null;
}

// What a visitor is told

/** Said once, before the visit. */
export const aCopy = (copy: CopiedSite) => `\n\nYou are looking at a saved copy of this website, so some buttons, menus and forms won't answer and some pages aren't there: that is because of the copy and never the website's doing, so when it happens, say what you would have done next and go on with what is there.${copy.ends ? " The copy ends before a cart, a checkout, a search or a sign-in. When your next step is one of those, press the button for it. That counts as done, so then leave with the reason task_done." : ""}`;
export const NO_ANSWER_HERE = "That doesn’t answer in the saved copy. It may well work on the website, so say what you would have done next, and go on.";
export const NOT_IN_COPY = "This page isn’t in the saved copy. The website itself has it, so go back and look at something else.";
/** Said again before the questions: by then people forget it, and call it a fault. */
export const missedInCopy = (v: Pick<Visit, "steps">) => (v.steps.some((s) => s.copy) ? "\n\nSome of what you pressed didn't answer, or led to a page that wasn't there, because it was a saved copy. Leave that out of your answers and ratings: it says nothing about the website. What you couldn't find on the pages that were there does count." : "");
/** For whoever writes and checks the report. */
export const copyRules = (setup: Pick<Setup, "copy">) => (setup.copy ? "- Visitors went through a saved copy of the website: pages as they looked, without anything a script does. Its cart, checkout, search, sign-in, filters, chat, videos and most menus and pickers can't answer there, and pages that weren't saved can't be opened. The records say \"saved copy\" where that happened. Never report any of it, nor broken links, missing pages or speed, and never write that something doesn't work. What can be seen on the pages does count: words, prices, order, looks, and what isn't said.\n" : "");
/** What a step says of it in the records. */
export const copyNote = (s: Pick<Step, "copy">) => (s.copy === "control" ? " | didn't answer, because of the saved copy" : s.copy === "page" ? " | leads to a page that isn't in the saved copy" : s.copy === "nowhere" ? " | on the note that a page isn't in the saved copy" : "");

/** The same for people, beside the step. Null for a step where the copy had what they pressed. */
export const copyStep = (s: Pick<Step, "copy">): string | null => (s.copy ? { control: "This doesn’t answer in the saved copy.", page: "This leads to a page that isn’t in the saved copy.", nowhere: "This page isn’t in the saved copy." }[s.copy] : null);

// What isn't held against the website

const NOT = String.raw`(?:does|do|did|was|were|is|are|wo|will|ca|can|could|would)(?:n[’']?t| not|not)|never|cannot|fail(?:s|ed)? to|unable to|not able to`;
const THING = String.raw`buttons?|links?|menus?|cart|basket|bag|check-?out|search(?: box| bar| field)?|forms?|sign-?in|sign-?up|log-?in|filters?|sorting|pickers?|selectors?|drop-?downs?|tabs?|chat|videos?|player|carousels?|sliders?|slides|galler(?:y|ies)|pop-?ups?|maps?|calendars?|hamburger|icons?|fields?|swatch(?:es)?|options?|toggles?|accordions?|controls?|sign up|sign in|log in`;
const ANSWERS = String.raw`(?:respond|react|answer(?! (?:the|their|this|that|any|a|where|what|how|why|when|whether|questions?)\b)|submit|play|expand|function|load|open|close|scroll|slide|do anything|lead anywhere|go anywhere|change anything|have (?:any|an) effect|work(?! with| for| as|ing (?:hours|days)))(?:s|ed|ing)?`;
const words = (...parts: string[]) => new RegExp(parts.join(""), "i");
/** A part that is there and doesn't answer. */
const DEAD = [
  words(String.raw`\b(?:${THING})\b[^.;]{0,60}\b(?:${NOT})\s+(?:\w+\s+)?${ANSWERS}\b`), words(String.raw`\b(?:${NOT})\s+(?:\w+\s+)?${ANSWERS}\b[^.;]{0,40}\b(?:${THING})\b`),
  words(String.raw`\b(?:${THING})\b[^.;]{0,50}\b(?:unresponsive|(?:is|are|was|were|seems?|seemed) (?:broken|dead|inactive)|not (?:responsive|working|functional|clickable)|(?:do|does|did) nothing|doing nothing|no (?:response|effect|reaction|results?)|leads? (?:to )?nowhere)\b`),
  /\b(?:broken|dead|unresponsive|non-?(?:working|functional|responsive)|inactive) (?:\w+ )?(?:buttons?|links?|menus?|cart|checkout|search|forms?|filters?|pickers?|sign-?in|log-?in|chat|videos?|controls?|pages?|clicks?|ends?)\b/i, /\bnothing (?:at all )?(?:happens|happened|opens|opened|responds)\b/i,
  /\b(?:cart|basket|bag|check-?out|sign-?(?:in|up)|log-?in|search|forms?)\b[^.;]{0,30}\b(?:can(?:[’']?t|not)|could(?:n[’']?t| not)|never) be (?:reached|opened|used|completed|finished|submitted|sent)\b/i,
];
/** Something a script would have done for them. */
const CANT = /\b(?:can(?:[’']?t|not| not)|could(?:n[’']?t| not)|unable to|not able to|fail(?:s|ed)? to|never managed to)\s+(?:even |actually |really )?(?:sign (?:in|up)|log ?in|check ?out|search|filter|sort|submit|subscribe|register|buy|purchase|order|book|pay|(?:add|put|get)\b[^.;]{0,50}\b(?:cart|basket|bag)|(?:open|use|reach|complete|finish|get (?:in)?to|proceed to|play|press|click|close)\b[^.;]{0,30}\b(?:cart|basket|bag|check-?out|menus?|search|filters?|forms?|videos?|chat|buttons?|links?|pop-?ups?|log-?in|sign-?in|(?:size|color|colour) \w+))\b/i;
/** A page that wasn't saved. */
const GONE = /\bsaved copy\b|\bpages? (?:is|are|was|were|seems?|appears?) (?:missing|not (?:found|there|available)|gone|unavailable)\b|\bpages? (?:is|are|was|were|does|do)(?:n[’']?t| not) (?:there|exist|found|available|open|load)\b|\bmissing pages?\b|\b404\b|\bpage not found\b|\bbroken links?\b/i;
const SLOW = /\b(?:slow(?:ly)?|sluggish|long|ages|forever)\b[^.;]{0,25}\b(?:load(?:s|ed|ing)?|open(?:s|ed|ing)?|appear(?:s|ed)?|respond(?:s|ed)?)\b|\bload(?:s|ed|ing)?\b[^.;]{0,20}\b(?:slow(?:ly)?|times?|speed|long)\b/i;
/** Whether a sentence blames the website for what only its copy lacks. */
const ofCopy = (said: string) => DEAD.some((re) => re.test(said)) || CANT.test(said) || GONE.test(said) || SLOW.test(said);
const sentences = (text: string) => text.match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)|[.!?]+/g)?.map((s) => s.trim()).filter(Boolean) ?? [];
/** A finding that only the copy caused. Its title says so, or it is about speed, or its words do and every step it rests on is one where the copy let them down. */
function onlyTheCopy(run: Pick<Run, "visits">, f: Finding): boolean {
  if (f.area === "performance" || ofCopy(f.title)) return true;
  const steps = f.evidence.map((e) => ({ all: run.visits.find((v) => v.id === e.visitor)?.steps ?? [], at: e.step }));
  return ofCopy(f.detail) && steps.length > 0 && steps.every(({ all, at }) => Boolean(all[at]?.copy || all[at - 1]?.copy));
}
/** A report without what the copy alone caused, with how many findings that was. Of any other test it stays the very same. */
export function withoutCopy(run: Pick<Run, "setup" | "visits">, a: Analysis): Analysis {
  if (!run.setup.copy) return a;
  const findings = a.findings.filter((f) => !onlyTheCopy(run, f)).map((f, n) => ({ ...f, id: `F${n + 1}` })), gone = a.findings.length - findings.length, own = (list: string[]) => list.filter((t) => !ofCopy(t));
  const summary = sentences(a.summary).filter((s) => !ofCopy(s)).join(" ");
  return { ...a, findings, summary: summary || "Visitors looked at the saved pages. What they found is below.", headline: ofCopy(a.headline) ? (findings[0]?.title ?? "No problem stood out on the saved pages") : a.headline, groupNotes: own(a.groupNotes), checkWithPeople: own(a.checkWithPeople), earlier: a.earlier.filter((e) => !ofCopy(e.title)), ...(gone ? { leftOut: gone } : {}) };
}

/** Checks of the pages themselves, which look the same in a copy. All others need the website's own server, its scripts, its links or its cookies. */
const IN_A_COPY = ["contrast", "alt", "names", "labels", "lang", "order", "viewport", "overflow", "targets", "title", "description", "h1", "share", "axe", "zoom", "keyboards", "autofill",
  "textSize", "stretched", "overlap", "cutText", "leftovers", "letters", "slips", "year", "comfort", "onPicture", "altWords", "linkWords", "langRight", "phoneZoom", "required"];
export function checksOfCopy(all: Check[]): { checks: Check[]; leftOut: number } { const checks = all.filter((c) => IN_A_COPY.includes(c.id)); return { checks, leftOut: all.length - checks.length }; }

// Tasks

/** A question to answer, such as “how to book”, isn't a thing to do. */
const QUESTION = /\b(?:how|where|whether|if|what|which|why|when|who)\b[^,;.]*/gi;
const DOES = /(?:^|[,;.]\s*|\b(?:and|then|to go|try to|want to|please)\s+)(?:then\s+)?(?:go (?:to|through) (?:the )?(?:cart|basket|check-?out)|buy|purchase|pay\b|order\b|book\b|reserve|rent\b|hire\b|search\b|filter|sort\b|register|subscribe|sign (?:up|in)|log ?in|check ?out|join\b|donate|apply\b|submit|send\b|upload|download|contact\b|message\b|chat\b|enrol|create an? |get a quote|request a|(?:add|put)\b[^,;.]*\b(?:cart|basket|bag|wishlist))/i;
/** Why a task can't be done in a copy, or null. `has` says whether a page is in it. */
export function copyCantDo(task: string, goal?: Setup["goal"], has: (page: string) => boolean = () => true): string | null {
  const other = "Choose another task, or let the test end at the last page that is in the copy.";
  if (goal?.page && !has(goal.page)) return `The page ${goal.page} isn’t in the saved copy, so nobody could get there. ${other}`;
  return DOES.test(task.trim().replace(QUESTION, "")) ? `A saved copy has no cart, checkout, search, forms or sign-in, so nobody could finish this task. ${other}` : null;
}
/** A press that would have gone on to what the copy ends before. */
export const goesOn = (target: string) => /\b(?:cart|basket|bag|buy|purchase|order|check ?out|pay|book|reserve|rent|sign ?(?:up|in)|log ?in|register|subscribe|join|search|send|submit|donate|apply|request|contact|get started|start|continue|next step)\b/i.test(target) && !/\b(?:next|previous) (?:picture|slide|image|photo)\b/i.test(target);

// What the report says

const day = (iso: string) => new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" }).format(new Date(iso));
/** What stands at the top of the report, wherever it goes. Null for a test of the live website. */
export function copySaid(run: Pick<Run, "setup">): string | null {
  const { copy, url } = run.setup;
  return copy ? `Tested on a saved copy of ${new URL(url).hostname.replace(/^www\./, "")} from ${day(copy.at)}: ${copy.pages} ${copy.pages === 1 ? "page" : "pages"}. Cart, checkout, search and sign-in weren’t part of it.` : null;
}
/** How much the code took out, for whoever asks how the report was made. */
export function copyLeftOut(run: Pick<Run, "setup" | "analysis" | "audit">): string | null {
  if (!run.setup.copy) return null;
  const n = run.analysis?.leftOut ?? 0, m = run.audit?.leftOut ?? 0, said = [n && `${n} ${n === 1 ? "finding" : "findings"} about parts that can’t work in a copy`, m && `${m} ${m === 1 ? "check that needs" : "checks that need"} the live website`].filter(Boolean).join(" and ");
  return said ? `The report left out ${said}.` : null;
}
