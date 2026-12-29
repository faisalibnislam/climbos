// The accessibility report: what the checks found, by WCAG rule, and beside it what simulated people with access needs ran into.
// It says what was found and what wasn't looked at. It never says that a site conforms.
import { sameSite } from "./audit.ts";
import type { Extra } from "./extra.ts";
import { escapeHtml, figureCss, plural, vars } from "./figures.ts";
import { heardGaps } from "./heard.ts";
import { cutText } from "./post.ts";
import { brandCss, pageCss, type Brand } from "./report.ts";
import { withoutOldName } from "./saved.ts";
import { completed, title, type AccessRule, type Check, type Finding, type Place, type Run, type Step } from "./types.ts";

type Level = "A" | "AA";
/** WCAG 2.2's success criteria at levels A and AA, with the W3C's names. Copied from https://www.w3.org/TR/WCAG22/. */
export const CRITERIA: Record<string, { name: string; level: Level }> = Object.fromEntries(([
  ["1.1.1", "Non-text Content", "A"], ["1.2.1", "Audio-only and Video-only (Prerecorded)", "A"], ["1.2.2", "Captions (Prerecorded)", "A"], ["1.2.3", "Audio Description or Media Alternative (Prerecorded)", "A"], ["1.2.4", "Captions (Live)", "AA"], ["1.2.5", "Audio Description (Prerecorded)", "AA"],
  ["1.3.1", "Info and Relationships", "A"], ["1.3.2", "Meaningful Sequence", "A"], ["1.3.3", "Sensory Characteristics", "A"], ["1.3.4", "Orientation", "AA"], ["1.3.5", "Identify Input Purpose", "AA"],
  ["1.4.1", "Use of Color", "A"], ["1.4.2", "Audio Control", "A"], ["1.4.3", "Contrast (Minimum)", "AA"], ["1.4.4", "Resize Text", "AA"], ["1.4.5", "Images of Text", "AA"], ["1.4.10", "Reflow", "AA"], ["1.4.11", "Non-text Contrast", "AA"], ["1.4.12", "Text Spacing", "AA"], ["1.4.13", "Content on Hover or Focus", "AA"],
  ["2.1.1", "Keyboard", "A"], ["2.1.2", "No Keyboard Trap", "A"], ["2.1.4", "Character Key Shortcuts", "A"], ["2.2.1", "Timing Adjustable", "A"], ["2.2.2", "Pause, Stop, Hide", "A"], ["2.3.1", "Three Flashes or Below Threshold", "A"],
  ["2.4.1", "Bypass Blocks", "A"], ["2.4.2", "Page Titled", "A"], ["2.4.3", "Focus Order", "A"], ["2.4.4", "Link Purpose (In Context)", "A"], ["2.4.5", "Multiple Ways", "AA"], ["2.4.6", "Headings and Labels", "AA"], ["2.4.7", "Focus Visible", "AA"], ["2.4.11", "Focus Not Obscured (Minimum)", "AA"],
  ["2.5.1", "Pointer Gestures", "A"], ["2.5.2", "Pointer Cancellation", "A"], ["2.5.3", "Label in Name", "A"], ["2.5.4", "Motion Actuation", "A"], ["2.5.7", "Dragging Movements", "AA"], ["2.5.8", "Target Size (Minimum)", "AA"],
  ["3.1.1", "Language of Page", "A"], ["3.1.2", "Language of Parts", "AA"], ["3.2.1", "On Focus", "A"], ["3.2.2", "On Input", "A"], ["3.2.3", "Consistent Navigation", "AA"], ["3.2.4", "Consistent Identification", "AA"], ["3.2.6", "Consistent Help", "A"],
  ["3.3.1", "Error Identification", "A"], ["3.3.2", "Labels or Instructions", "A"], ["3.3.3", "Error Suggestion", "AA"], ["3.3.4", "Error Prevention (Legal, Financial, Data)", "AA"], ["3.3.7", "Redundant Entry", "A"], ["3.3.8", "Accessible Authentication (Minimum)", "AA"],
  ["4.1.2", "Name, Role, Value", "A"], ["4.1.3", "Status Messages", "AA"],
] as [string, string, Level][]).map(([id, name, level]) => [id, { name, level }]));
const ORDER = Object.keys(CRITERIA);

/** The criteria among axe's tags: `wcag1410` is 1.4.10. */
export const criteriaOf = (tags: string[]): string[] => [...new Set(tags.flatMap((t) => { const m = /^wcag(\d)(\d)(\d+)$/.exec(t), id = m ? `${m[1]}.${m[2]}.${m[3]}` : ""; return Object.hasOwn(CRITERIA, id) ? [id] : []; }))];

/** Which criteria climbOS's own measured checks speak to. axe's rules for these are switched off, so they are told once. */
export const OWN: Record<string, string[]> = { contrast: ["1.4.3"], onPicture: ["1.4.3"], dark: ["1.4.3"], altWords: ["1.1.1"], linkWords: ["2.4.4"], langRight: ["3.1.1"], sound: ["1.4.2"], alt: ["1.1.1"], names: ["4.1.2", "2.4.4"], labels: ["1.3.1", "3.3.2"], lang: ["3.1.1"], order: ["1.3.1"], title: ["2.4.2"], keys: ["2.1.1", "2.1.2", "2.4.7"], zoom: ["1.4.10"] };
const aLink = (html: string) => /^<a[\s>]/i.test(html);
/** The walk with the Tab key looks for several things at once, and one check covers buttons and links. Only what was found is held against the page. */
function brokenBy(c: Check): string[] {
  const own = OWN[c.id]!;
  if (c.id === "names") return own.filter((id) => id !== "2.4.4" || c.examples.some(aLink) || c.places?.some((p) => aLink(p.snippet)));
  if (c.id !== "keys") return own;
  const found = [...(/never left it/.test(c.detail) ? ["2.1.2"] : []), ...(c.examples.some((x) => /^(No visible focus|Out of sight): /.test(x)) ? ["2.4.7"] : [])];
  return found.length ? found : own;
}

export const MOST_ACCESS_RULES = 60, MOST_ACCESS_BYTES = 40_000, MOST_SNIPPET = 300;
/** The broken rules a report keeps. When they take too much room the examples of the least serious go first. */
export function accessOf(x: Extra): AccessRule[] {
  const rules = (x.rules ?? []).slice(0, MOST_ACCESS_RULES).map((r): AccessRule => ({
    id: r.id, help: cutText(r.help, MOST_SNIPPET), impact: r.impact, criteria: criteriaOf(r.tags ?? []), places: r.places, pages: r.pages,
    examples: (r.examples ?? []).slice(0, 3).map((p) => ({ page: p.page, selector: cutText(p.selector, MOST_SNIPPET), snippet: cutText(p.snippet, MOST_SNIPPET) })),
  }));
  const big = () => new TextEncoder().encode(JSON.stringify(rules)).length > MOST_ACCESS_BYTES;
  for (let n = rules.length - 1; n >= 0 && big(); n--) while (rules[n]!.examples.length && big()) rules[n]!.examples.pop();
  while (big()) rules.pop();
  return rules;
}

export type AccessItem = { title: string; detail: string; examples: string[]; places: Place[] };
export type AccessReport = {
  tested: { pages: number; date: string };
  /** Only criteria with something found, in number order. */
  criteria: { id: string; name: string; level: Level; result: "problem" | "warning"; items: AccessItem[] }[];
  /** Criteria that one of climbOS's own checks speaks to, where nothing at all was found. */
  passed: string[];
  /** Accessibility findings that people with an access need hit, and how many of them did. */
  people: { finding: Finding; needs: string[]; hit: number }[];
  /** How many people with each access need finished their visit. Everyone counted above is one of them. */
  took: { need: string; count: number }[];
  /** What nobody and nothing looked at, in sentences. */
  notChecked: string[];
  /** False for a test made before the broken rules were kept. */
  full: boolean;
  /** Why it isn't full: the rules couldn't be tried on this website. */
  missed: boolean;
  /** Whose visits these are, when a test has audiences. */
  audiences: string[];
};
const MOST_LISTED = 20;
const withNeed = (run: Run) => completed(run).filter((v) => v.persona.need !== "none");
const listed = (all: string[]) => (all.length > MOST_LISTED ? [...all.slice(0, MOST_LISTED), `And ${all.length - MOST_LISTED} more.`] : all);
const pathOf = (url: string) => { try { return new URL(url).pathname; } catch { return url; } };
const pageOf = (s: Step) => (s.pageTitle.trim() ? `“${s.pageTitle.trim()}” (${pathOf(s.url)})` : pathOf(s.url));

/** The page a check speaks of, when nothing else names it. The keyboard and the zoom are tried on the home page only. */
function whereOf(c: Check, pages: { url: string }[]): string {
  const home = pages[0]?.url;
  if (!home || c.places?.length || c.examples.some((x) => /^https?:/.test(x))) return "";
  return c.id === "keys" || c.id === "zoom" ? ` On the home page, ${home}.` : pages.length === 1 ? ` On ${home}, the only page checked.` : "";
}

/** `maker` is who the report says made it. */
export function accessReport(run: Run, maker = "climbOS"): AccessReport | null {
  const { audit } = withoutOldName(run);
  if (!audit || run.setup.subject) return null;
  const found = new Map<string, AccessReport["criteria"][number]>();
  const add = (id: string, result: "problem" | "warning", item: AccessItem) => {
    const c = found.get(id) ?? { id, ...CRITERIA[id]!, result, items: [] };
    if (result === "problem") c.result = result;
    c.items.push(item);
    found.set(id, c);
  };
  const own = audit.checks.filter((c) => Object.hasOwn(OWN, c.id));
  for (const c of own) {
    if (c.result !== "fail" && c.result !== "warning") continue;
    // A skipped heading level is worth fixing, but WCAG doesn't forbid it.
    for (const id of brokenBy(c)) {
      const links = c.id === "names" && id === "2.4.4", places = (c.places ?? []).filter((p) => !links || aLink(p.snippet));
      add(id, c.result === "fail" && c.id !== "order" ? "problem" : "warning", { title: c.title, detail: `${c.detail}${whereOf(c, audit.pages)}`, examples: links ? c.examples.filter(aLink) : c.examples, places });
    }
  }
  for (const r of audit.access ?? []) for (const id of r.criteria) if (Object.hasOwn(CRITERIA, id)) add(id, r.impact === "critical" || r.impact === "serious" ? "problem" : "warning", { title: r.help, detail: `${plural(r.places, "place")} on ${plural(r.pages, "page")}.`, examples: [], places: r.examples });

  // Facts about the pages that came up while someone listened to them. Another site they went on to isn't this one's to fix.
  const homes = [run.setup.url, audit.pages[0]?.url ?? ""], finished = withNeed(run), readers = finished.filter((v) => v.persona.need === "screenReader");
  const steps = readers.flatMap((v) => v.steps).filter((s) => homes.some((h) => sameSite(s.url, h)));
  const unreached = new Set<string>(), unsure = new Set<string>(), controls = new Set<string>(), pictures = new Set<string>(), long = new Set<string>();
  for (const s of steps) {
    const page = pageOf(s);
    if (s.outOfReach) unreached.add(`${s.pressed ?? "A control whose name wasn’t kept"}, on ${page}`);
    if (s.maybeOutOfReach) unsure.add(`${s.pressed ?? "A control whose name wasn’t kept"}, on ${page}`);
    if (!s.heard) continue;
    const { nameless, more } = heardGaps(s.heard);
    for (const n of nameless) (n.what === "picture" ? pictures : controls).add(`${n.what}${n.after ? `, after ${n.after}` : ""}, on ${page}`);
    if (more) long.add(page);
  }
  if (unreached.size) add("2.1.1", "problem", { title: "Can’t be reached with the keyboard", detail: `${plural(unreached.size, "control")} never took the keyboard’s focus when a simulated person with a screen reader went to press ${unreached.size === 1 ? "it" : "them"}. A screen reader’s own click still worked. Someone who uses only a keyboard can’t press ${unreached.size === 1 ? "it" : "them"}.`, examples: listed([...unreached]), places: [] });
  for (const x of unreached) unsure.delete(x);
  if (unsure.size) add("2.1.1", "warning", { title: "Check that the keyboard gets there too", detail: `${plural(unsure.size, "part")} of a page took a click and never took the keyboard’s focus. The keyboard does get to something else in the same card, but that may not do the same. Try it with the Tab and Enter keys.`, examples: listed([...unsure]), places: [] });
  const silent = "Heard during the visits, in the parts that were kept. There may be more.";
  if (controls.size) add("4.1.2", "warning", { title: "Read out without a name", detail: `${plural(controls.size, "thing")} had no name to read out. ${silent}`, examples: listed([...controls]), places: [] });
  if (pictures.size) add("1.1.1", "warning", { title: "Pictures read out without a description", detail: `${plural(pictures.size, "picture")} had no description to read out. ${silent}`, examples: listed([...pictures]), places: [] });

  const passed = ORDER.filter((id) => !found.has(id) && own.some((c) => c.result === "pass" && OWN[c.id]!.includes(id)) && !own.some((c) => (c.result === "fail" || c.result === "warning") && OWN[c.id]!.includes(id)));
  const people = (run.analysis?.findings ?? []).filter((f) => (f.areas ?? [f.area]).includes("accessibility")).flatMap((finding) => {
    const who = finished.filter((v) => finding.visitors.includes(v.id));
    return who.length ? [{ finding, needs: [...new Set(who.map((v) => title("need", v.persona.need)))], hit: who.length }] : [];
  });
  const took = new Map<string, number>();
  for (const v of finished) { const need = title("need", v.persona.need); took.set(need, (took.get(need) ?? 0) + 1); }
  const notChecked = [
    "Rules that aren’t named in this report weren’t shown to pass. Many of them, such as captions that match what is said, need a person to judge.",
    "The size of things to tap is in the test’s technical checks and not here, because its WCAG rule has exceptions a program can’t judge.",
    audit.checks.some((c) => c.id === "keys" || c.id === "zoom") ? "The walk with the Tab key and the zoom to 400% covered the home page only." : "Nobody walked through the pages with the Tab key or zoomed in to 400%.",
    ...(!readers.length ? ["Nobody in this test used a screen reader, so nothing here comes from listening to the pages."] : [
      ...(long.size ? [`${maker} reads only the start of a very long page. The rest of ${long.size === 1 ? "this page" : "these pages"} wasn’t read out to anyone: ${listed([...long]).join("; ")}.`] : []),
      `Some things that take a click look like plain text to a program, because neither the element nor the mouse pointer over it says so. ${maker} read those out as words, and the people in this test couldn’t press them. Try each thing you can click with a real screen reader.`,
      "Parts of a page that its code closes off from other programs (closed shadow roots) may not have been read out.",
      "Names were worked out the way browsers do it. VoiceOver, NVDA and other screen readers can say some of them differently.",
    ]),
  ];
  return { tested: { pages: audit.pages.length, date: run.date }, criteria: ORDER.flatMap((id) => found.get(id) ?? []), passed, people, took: [...took].map(([need, count]) => ({ need, count })), notChecked, full: audit.access !== undefined, missed: audit.accessMissed === true, audiences: [...new Set(run.visits.flatMap((v) => v.audience ?? run.setup.audience?.name ?? []))] };
}

/** Always in the report, whatever was found. */
export const NOT_CONFORMANCE = "Automated checks and simulated people find some barriers, not all. This report is not a statement of conformance. A full audit by a person, with real assistive technology, is still needed for that.";
const NOT_FULL = "This test was made before climbOS kept the full list of rules. Run a new test for it.";
const MISSED = "The full list of rules couldn’t be tried on this website, so only climbOS’s own checks are here.";
const WORD = { problem: "Problem", warning: "Could be better" } as const;

/** The report as one page, with no script and nothing loaded from outside. Empty when the test has none. A branded one never names climbOS. */
export function accessHtml(run: Run, brand?: Brand | null): string {
  const maker = brand ? brand.company || "this test" : "climbOS", r = accessReport(run, maker);
  if (!r) return "";
  // Words from the page under test stay as they are, whatever they name: those go through `page`.
  const page = escapeHtml, e = (s: string) => escapeHtml(brand ? s.replaceAll("climbOS", () => maker) : s);
  const day = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" }).format(new Date(r.tested.date)), everyone = r.took.reduce((n, t) => n + t.count, 0);
  const section = (heading: string, note: string, body: string) => `<section class="rf-block part"><h2>${e(heading)}</h2>${note && `<p class=rf-note>${e(note)}</p>`}${body}</section>`;
  const list = (all: string[]) => (all.length ? `<ul class=examples>${all.map((x) => `<li>${page(x)}</li>`).join("")}</ul>` : "");
  const item = (i: AccessItem) => `<li><b>${e(i.title)}</b><br>${e(i.detail)}${i.places.length ? i.places.map((p) => `<div class=place><span class=muted>${page(p.page)}</span><br><code>${page(p.selector)}</code><pre>${page(p.snippet)}</pre></div>`).join("") : list(i.examples)}</li>`;
  const rule = (id: string) => `${id} ${CRITERIA[id]!.name} (level ${CRITERIA[id]!.level})`;
  const quotes = (f: Finding) => f.evidence.flatMap((ev) => {
    const v = withNeed(run).find((x) => x.id === ev.visitor), s = v?.steps[ev.step];
    return v && s?.act.comment.trim() ? [`<blockquote>“${e(s.act.comment)}”<span class=muted>${page([v.persona.name, title("need", v.persona.need), ...(r.audiences.length > 1 && v.audience ? [v.audience] : []), `on ${pageOf(s)}`].join(", "))}</span>${s.heard ? `<details><summary>What the screen reader read</summary><pre>${page(s.heard.replace(/^climbOS/m, () => maker))}</pre></details>` : ""}</blockquote>`] : [];
  }).slice(0, 3).join("");

  const problems = `${r.full ? "" : `<p class=caution>${e(r.missed ? MISSED : NOT_FULL)}</p>`}${r.criteria.length ? r.criteria.map((c) => `<article><h3>${e(rule(c.id))} <span class="res ${c.result === "problem" ? "fail" : "warning"}">${WORD[c.result]}</span></h3><ul class=items>${c.items.map(item).join("")}</ul></article>`).join("") : "<p>The checks that were run found nothing. That doesn’t show there is nothing to find.</p>"}`;
  const felt = !everyone ? "<p>Nobody in this test had an access need.</p>" : r.people.length ? r.people.map((p) => `<article><h3>${e(p.finding.title)}</h3><p class=muted>${e(`${p.hit} of ${everyone} simulated ${everyone === 1 ? "person" : "people"} with an access need: ${p.needs.join(", ")}`)}</p><p>${e(p.finding.detail)}</p>${quotes(p.finding)}<p class=fix><b>Fix</b>${e(p.finding.recommendation)}</p></article>`).join("") : "<p>None of them ran into an accessibility problem that made it into the findings. Real people still might.</p>";
  const head = brand ? `<div class=brand>${brand.logo ? `<img alt="${escapeHtml(brand.company)}" src="${escapeHtml(brand.logo)}">` : `<b>${escapeHtml(brand.company)}</b>`}</div>` : "";
  const foot = brand ? [brand.footer || brand.company, brand.website].filter(Boolean).map(escapeHtml).join(" · ") : "Made with climbOS";
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><title>${page(`Accessibility report: ${run.setup.url}`)}</title><style>${vars}${figureCss}${pageCss}${css}${brandCss(brand)}</style></head><body class=rp><main class=rf>${head}<h1>Accessibility report</h1><p>${escapeHtml(run.setup.url)}<br><span class=muted>${e(`${day} · ${plural(r.tested.pages, "page")} checked${r.audiences.length ? ` · ${r.audiences.length > 1 ? "Audiences" : "Audience"}: ${r.audiences.join(", ")}` : ""}`)}</span></p><p class=caution>${e(NOT_CONFORMANCE)}</p>${
    section("Problems by WCAG rule", "Facts about the pages, from the checks and from what a screen reader met during the visits. Numbers and names are from WCAG 2.2, levels A and AA.", problems)}${
    section("What people with access needs ran into", everyone ? `What simulated people said and did, kept apart from the facts above. Finished their visit: ${r.took.map((t) => `${t.need} ${t.count}`).join(", ")}.` : "", felt)}${
    section("Rules that passed", "The checks for these found nothing wrong. Each check covers part of its rule, so the rest of the rule may still be broken.", r.passed.length ? `<ul class=dots>${r.passed.map((id) => `<li>${e(rule(id))}</li>`).join("")}</ul>` : "<p>None.</p>")}${
    section("Not checked", "", `<ul class=dots>${r.notChecked.map((n) => `<li>${page(n)}</li>`).join("")}</ul><p class=last>Simulated people don’t replace a test with people who use a screen reader or another aid every day. Nothing here says whether a law is met.</p>`)}<footer>${foot}</footer></main></body></html>`;
}
const css = `.part .last{margin-top:14px}h1{margin:0 0 8px;font-size:28px;line-height:1.2}.part article{padding:4px 0 12px}.items{padding-left:18px;margin:0;display:grid;gap:14px}.part h3 .res{margin-left:8px;font-size:13px}.place{margin-top:8px;overflow-wrap:anywhere}pre{margin:6px 0 0;padding:10px 12px;border-radius:8px;background:var(--tint);white-space:pre-wrap;overflow-wrap:anywhere;font:12px/1.5 ui-monospace,Menlo,monospace}code{font:12px ui-monospace,Menlo,monospace}`;
