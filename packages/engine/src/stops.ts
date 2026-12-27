// "What stops people buying" and "Promised and found", as a report shows them. The people and their words come from objections.ts and promises.ts, counted from the visits.
// Tests from before they were asked have neither part. Their styles stand with them, so every other report stays as it was, letter by letter.
import { block, escapeHtml as e, mark, pct, plural, portrait, reportWords, type FaceSource } from "./figures.ts";
import type { PictureSource } from "./insight.ts";
import { askedWhy, objections, type Objection } from "./objections.ts";
import { promises, type Promised } from "./promises.ts";
import { completed, type Analysis, type Run, type Visit } from "./types.ts";

const UNGRADED = "Not part of the grade.";
/** The most reasons shown with their quotes, and the most broken promises shown with their screens. The rest are named under them. */
const REASONS = 6, SCREENS = 4;
/** What the website wants, as the heading says it. Without the writer's word for it, one that fits any site. */
const wants = (run: Run) => run.analysis?.stops?.wants ?? "going further";
const byId = (run: Run) => new Map(completed(run).map((v) => [v.id, v]));
/** Of a sentence that goes on, so without the full stop somebody may have typed. */
const bare = (s: string) => s.replace(/[.\s]+$/, "");

const css = `.rf .rf-stop{margin-top:16px}.rf-stop>li{display:grid;grid-template-columns:5.4em minmax(0,1fr);gap:4px 18px;padding:16px 0;border-top:1px solid var(--line);break-inside:avoid}.rf-stop .rf-of{font-size:22px;line-height:1.2;font-weight:640;font-variant-numeric:tabular-nums;white-space:nowrap}.rf-stop .rf-of+div>b{display:block;font-size:15px;line-height:1.4}.rf-stop .rf-reach{display:block;max-width:320px;margin:8px 0 2px}.rf .rf-quote{display:grid;grid-template-columns:auto minmax(0,1fr);gap:8px;margin-top:8px;max-width:72ch;overflow-wrap:anywhere}.rf-quote .rf-face.rf-small-face{margin:0}
.rf .rf-more{margin-top:12px}.rf-more summary{cursor:pointer;color:var(--accent)}.rf .rf-more ul{margin-top:8px;display:grid;gap:6px}.rf-expected>.rf-said,.rf-expected>.rf-kept{margin-top:14px!important}
.rf .rf-kept{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(400px,100%),1fr));gap:12px}.rf-kept>li{border:1px solid var(--line);border-radius:12px;padding:16px 18px;background:var(--bg);break-inside:avoid;min-width:0;display:flex;flex-direction:column}.rf-whose{display:grid;grid-template-columns:auto minmax(0,1fr);gap:0 10px;align-items:center}.rf-whose .rf-face.rf-small-face{width:30px;height:30px;font-size:11px;margin:0;grid-row:1/3}.rf-whose b,.rf-whose small{line-height:1.35}.rf .rf-how{display:flex;gap:7px;align-items:center;margin-top:10px;font-weight:600}
.rf-sides2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 16px;margin-top:8px}.rf-sides2>div{min-width:0;display:grid;grid-row:span 2;grid-template-rows:subgrid}.rf-sides2 p{overflow-wrap:anywhere;margin-top:2px}.rf-screen{display:block}.rf-screen img{display:block;width:100%;height:auto;max-height:250px;object-fit:cover;object-position:top;border:1px solid var(--line);border-radius:8px}
.rf-then{table-layout:fixed}.rf .rf-then{margin-top:22px}.rf-then th:not(:first-child),.rf-then td:not(:first-child){width:6.2em;white-space:nowrap;font-variant-numeric:tabular-nums}
@media(max-width:720px){.rf-stop>li{grid-template-columns:minmax(0,1fr)}.rf-kept>li{padding:14px}.rf-sides2{column-gap:12px}.rf-then th:not(:first-child),.rf-then td:not(:first-child){width:4.6em}}
@media print{.rf .rf-kept{grid-template-columns:repeat(2,minmax(0,1fr))}.rf-screen img{max-height:150px}.rf-stop .rf-of{font-size:16px}.rf-stop>li{padding:10px 0}}`;

function reason(o: Objection, of: number, people: Map<string, Visit>, from?: FaceSource) {
  const quotes = o.quotes.map((q) => `<p class=rf-quote>${portrait(people.get(q.visitor)!.persona, from, "rf-small-face")}<span>“${e(q.words)}” <small>${e(people.get(q.visitor)!.persona.name)}${q.page ? `, on “${e(q.page)}”` : ""}</small></span></p>`).join("");
  return `<li><span class=rf-of>${o.people.length}<small> of ${of}</small></span><div><b>${e(o.what)}</b><span class=rf-reach aria-hidden=true><i style="width:${pct((o.people.length / Math.max(of, 1)) * 100)}"></i></span>${quotes}</div></li>`;
}
/** What stops people, by how many said it. Empty when nobody was asked. */
function why(run: Run, from: FaceSource | undefined, still: boolean): string {
  const { of, asked, notFor, clear } = askedWhy(run), w = reportWords(run), n = asked - notFor.length, all = objections(run), people = byId(run), to = wants(run);
  if (!asked) return "";
  const some = (k: number) => plural(k, w.one), more = all.slice(REASONS), names = `<ul>${more.map((o) => `<li>${e(o.what)} <small>${o.people.length} of ${n}</small></li>`).join("")}</ul>`;
  const list = all.length ? `<ol class=rf-stop>${all.slice(0, REASONS).map((o) => reason(o, n, people, from)).join("")}</ol>${more.length ? (still ? `<div class=rf-more>${names}</div>` : `<details class=rf-more><summary>${plural(more.length, "more reason")}</summary>${names}</details>`) : ""}` : "";
  const none = !n ? `<p>${asked === 1 ? `The one ${w.one}` : `All ${some(asked)}`} said the website isn’t for someone like them, so there are no reasons to count.</p>` : all.length ? "" : `<p>${n === 1 ? `The one ${w.one} it is for named nothing` : `None of the ${some(n)} named anything`} that would keep them from ${to}.</p>`;
  const notes = [
    n && notFor.length ? `${some(notFor.length)} said the website isn’t for someone like them, so their reasons aren’t counted.` : "",
    all.length && clear.length ? `${clear.length} of the ${n} had nothing against it.` : "",
    asked < of ? `${some(of - asked)} came before this was asked.` : "",
  ].filter(Boolean).join(" ");
  const whom = asked < of ? `From ${asked} of ${some(of)}` : `From ${some(asked)}`;
  return block(`What stops people ${to}`, `${whom}${all.length > 1 ? ", the reason of most people first" : ""}. ${UNGRADED}`, `${none}${list}${notes ? `<p class=rf-note>${notes}</p>` : ""}`);
}

const HOW = { broken: "Not what they expected", partly: "Only partly" } as const;
function mismatch(p: Promised, v: Visit, from: FaceSource | undefined, picture: PictureSource, still: boolean) {
  const first = v.persona.name.split(" ")[0]!;
  const screen = (at: number | null, alt: string) => {
    const s = at === null ? undefined : v.steps[at], src = s && picture(s.screenshot);
    if (!s || !src) return "";
    const img = `<img loading=lazy alt="${e(alt)}" src="${e(src)}">`;
    return `<span class=rf-screen>${still ? img : `<a href="#${e(v.id)}-${at! + 1}">${img}</a>`}</span>`;
  };
  const found = p.found || (p.how === "partly" ? "Only part of it" : "Something else");
  return `<li><div class=rf-whose>${portrait(v.persona, from, "rf-small-face")}<b>${e(v.persona.name)}</b><small>${v.persona.age}, ${e(v.persona.occupation)}</small></div><p class=rf-how>${mark(p.how === "partly" ? "mid" : "bad")}${HOW[p.how as keyof typeof HOW]}</p><div class=rf-sides2><div><div><small>Expected</small><p>${e(p.expected)}</p></div>${screen(p.first, `The first screen ${first} saw`)}</div><div><div><small>Found${p.page ? ` on “${e(p.page)}”` : ""}</small><p>${e(found)}</p></div>${p.broke === p.first ? "" : screen(p.broke, `The screen where ${first} found out`)}</div></div></li>`;
}
/** What people expected and what became of it, the broken ones with both screens. Empty when nobody said what they expected. */
function kept(run: Run, from: FaceSource | undefined, picture: PictureSource, still: boolean): string {
  const all = promises(run), n = all.length, people = byId(run), count = (how: Promised["how"]) => all.filter((p) => p.how === how).length, off = all.filter((p) => p.how === "broken" || p.how === "partly");
  if (!n) return "";
  const parts = [count("partly") && `${count("partly")} found only part of it`, count("broken") && `${count("broken")} found something else`, count("never_checked") && `${count("never_checked")} never got far enough to tell`].filter(Boolean) as string[];
  const said = `<p class=rf-said><b>${count("kept")} of ${n}</b> found what they expected.${parts.length ? ` ${parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0]}.` : ""}</p>`;
  const rest = off.slice(SCREENS), lines = `<ul>${rest.map((p) => `<li>${e(people.get(p.visitor)!.persona.name)} expected “${e(bare(p.expected))}”${p.found ? ` and found “${e(bare(p.found))}”` : ""}.</li>`).join("")}</ul>`;
  return block("Promised and found", `What people expected at the first screen, and whether it was so. ${UNGRADED}`, `${said}${off.length ? `<ul class=rf-kept>${off.slice(0, SCREENS).map((p) => mismatch(p, people.get(p.visitor)!, from, picture, still)).join("")}</ul>` : ""}${rest.length ? (still ? `<div class=rf-more>${lines}</div>` : `<details class=rf-more><summary>${rest.length} more</summary>${lines}</details>`) : ""}`, "rf-expected");
}
/** Both parts, right after what to fix first. Without `picture` they are words alone, as on the one page of a quick check. */
export function stopsPart(run: Run, from?: FaceSource, picture: PictureSource = () => undefined, still = false): string {
  const both = `${why(run, from, still)}${kept(run, from, picture, still)}`;
  return both && `<style>${css}</style>${both}`;
}

/**
 * What changed since an earlier test: how many had each reason then and now, and how many found what they expected. Empty when either test never asked.
 * Which reasons are the same was settled when the newer report was written, against the test before it. Held against any other test, only reasons in the same words are compared.
 */
export function stopsSince(run: Run, previous: Run): string {
  const a = askedWhy(previous), b = askedWhy(run), n = a.asked - a.notFor.length, m = b.asked - b.notFor.length, rows: [string, string, string][] = [];
  if (n && m) {
    const old = objections(previous), linked = run.previousRun === previous.id, taken = new Set<Objection>();
    for (const o of objections(run)) {
      const was = old.find((x) => !taken.has(x) && ((linked && x.what === o.was) || x.what.toLowerCase() === o.what.toLowerCase()));
      if (was) taken.add(was);
      if (was || linked) rows.push([o.what, `${was?.people.length ?? 0} of ${n}`, `${o.people.length} of ${m}`]);
    }
    if (linked) for (const x of old) if (!taken.has(x)) rows.push([x.what, `${x.people.length} of ${n}`, `0 of ${m}`]);
  }
  const p = promises(previous), q = promises(run), table = (head: string, all: [string, string, string][]) => (all.length ? `<table class="rf-words rf-then"><tr><th>${head}</th><th>Before</th><th>Now</th></tr>${all.map(([what, x, y]) => `<tr><td><b>${e(what)}</b></td><td>${x}</td><td>${y}</td></tr>`).join("")}</table>` : "");
  const both = `${table(`What stops people ${wants(run)}`, rows)}${p.length && q.length ? table("Promised and found", [["Found what they expected", `${p.filter((x) => x.kept).length} of ${p.length}`, `${q.filter((x) => x.kept).length} of ${q.length}`]]) : ""}`;
  return both && `<style>${css}</style>${both}<p class=rf-note>${UNGRADED} One or two people more or less are normal between two tests.</p>`;
}

/** The same for programs and chat apps, in counts and words. Null when nobody was asked. */
export function stopsSummary(run: Run) {
  const { asked, notFor, clear } = askedWhy(run), all = promises(run), people = byId(run), name = (id: string) => people.get(id)!.persona.name, count = (how: Promised["how"]) => all.filter((p) => p.how === how).length;
  if (!asked) return null;
  return {
    what_stops_people: { from: wants(run), visitors_counted: asked - notFor.length, site_not_for_them: notFor.length, nothing_against_it: clear.length, reasons: objections(run).map((o) => ({ reason: o.what, visitors: o.people.length, said: o.quotes.map((q) => ({ visitor: name(q.visitor), words: q.words, page: q.page })) })) },
    promises: all.length ? { visitors_counted: all.length, kept: count("kept"), partly: count("partly"), broken: count("broken"), never_checked: count("never_checked"), not_as_expected: all.filter((p) => p.how === "broken" || p.how === "partly").map((p) => ({ visitor: name(p.visitor), expected: p.expected, found: p.found, page: p.page, kept: p.how === "partly" ? "partly" : "no" })) } : null,
  };
}
/** The writer's part of a report without how it sorted what people said, for whoever reads the counts above instead. */
export const unsorted = ({ stops: _, ...rest }: Analysis): Analysis => rest;
/** What one person said about it, as rows for their page. None for whoever wasn't asked. */
export function stopsSaid(v: Visit): [title: string, said: string][] {
  const i = v.interview, first = v.steps[0]?.act.expects, k = first ? i?.kept_promise : undefined, more = k?.different ? `: ${bare(k.different)}` : "";
  return [
    ...(first ? [["Expected at first", first] as [string, string]] : []), ...(k ? [["Was it so?", k.answer === "kept" ? "Yes" : k.answer === "never_checked" ? "They never got that far" : `${k.answer === "partly" ? "Partly" : "No"}${more}`] as [string, string]] : []),
    ...(i?.for_them === false ? [["Is it for them?", "No"] as [string, string]] : []), ...(i?.objections?.length ? [["Would stop them", i.objections.map((o) => bare(o.what)).join("; ")] as [string, string]] : []),
  ];
}
/** The first three reasons in one line, for a chat app that tells its person the result. */
export function stopsLine(run: Run): string | null {
  const s = stopsSummary(run)?.what_stops_people;
  return s?.reasons.length ? `What stops people ${s.from}: ${s.reasons.slice(0, 3).map((r) => `${bare(r.reason)} (${r.visitors} of ${s.visitors_counted})`).join("; ")}` : null;
}
