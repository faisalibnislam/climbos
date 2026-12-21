// Two tests side by side: a website and a competitor, or two versions of one website, seen by the same visitors.
// Every number is counted from the visits. Only visitors who finished both sides are compared one to one.
import { block, dial, escapeHtml as e, figureCss, one, pct, portrait, reportWords, vars, whole, type FaceSource } from "./figures.ts";
import { grasped, judged } from "./ad.ts";
import { inboxSummary, inboxVersusFigures } from "./inbox.ts";
import { pageCss, type Brand } from "./report.ts";
import { scorecard, stats } from "./scoring.ts";
import { addressOf, completed, nameOf, title, type Run, type Visit } from "./types.ts";

export type Relation = "competitor" | "versions" | "adToPage";
/**
 * What each side is called. An email's versions are its original subject line and the options tested beside it (`more` is a third side);
 * a website's two versions are A and B, and competitors go by name. An ad and the page it opens are two steps of one journey.
 */
export function sideNames(a: Run, b: Run, relation: Relation, more: Run[] = []): [string, string, ...string[]] {
  const letter = (i: number) => String.fromCharCode(65 + i), others = [b, ...more];
  if (relation === "versions") return (reportWords(a).inbox ? ["Original", ...others.map((_, i) => `Option ${letter(i)}`)] : [a, ...others].map((_, i) => `Version ${letter(i)}`)) as [string, string, ...string[]];
  if (relation === "adToPage") return ["The ad", "The landing page"];
  return [nameOf(a), nameOf(b), ...more.map(nameOf)];
}
/** The last thing counted on each side: a final button pressed, or for an email a reply's Send. */
const finalCount = (r: Run) => (reportWords(r).inbox ? { title: "Pressed Send on a reply", n: inboxSummary(r)?.replied ?? 0 } : { title: "Pressed a final button", n: stats(r).reachedFinal });
/** The words a comparison uses. A website's never change. */
const versusWords = (r: Run, relation: Relation = "versions") => {
  const w = reportWords(r), versions = relation === "versions";
  return {
    inbox: w.inbox, site: w.site, one: w.one, many: w.many, again: w.inbox ? w.again : "Would come back", byOne: `${w.one.charAt(0).toUpperCase()}${w.one.slice(1)} by ${w.one}`,
    marks: `The average of their marks for clarity, ease, trust and ${w.inbox ? "opening the next one" : "coming back"}, out of 5, and why they left.`,
    /** What sits under a side's name: the subject line of an email, the address of anything else. */
    under: (x: Run) => (w.inbox ? nameOf(x) : addressOf(x)),
    /** The line under the sides. Null for a website, which keeps its own. */
    note: (sides: number) => {
      const each = `${sides > 2 ? "every" : "both"} ${versions ? "version" : w.inbox ? "email" : "side"}${sides > 2 ? "" : "s"}`, tie = "They are simulated, and grades move a few points between tests, so treat a small gap as a tie.";
      return w.site ? null : w.inbox ? `The same ${w.many} read ${each}. ${tie}` : `The same ${w.many} tried ${each}. ${tie} This shows what each side makes hard. It doesn’t predict what real people will do.`;
    },
  };
};
/** Whom a count of what people thought is of, when some never noticed the ad. Left out for every other kind, whose counts are of everyone who finished. */
const among = <T extends Run[]>(all: T, of: number[]) => (reportWords(all[0]!).serp ? { of } : {});
/** Grades move about this much between two tests of the same thing, so a smaller gap says nothing. */
const CLOSE = 8;

const mean = (v: Visit) => { const i = v.interview!; return (i.clarity + i.ease + i.trust + i.would_return) / 4; };
export function versus(a: Run, b: Run) {
  const [x, y] = [scorecard(a), scorecard(b)];
  if (!x || !y || !a.analysis || !b.analysis) return null;
  const rows = [{ title: "Overall", a: x.overall, b: y.overall }, ...x.scores.flatMap((s) => { const o = y.scores.find((t) => t.id === s.id); return o ? [{ title: s.title, a: s.value, b: o.value }] : []; })];
  const others = new Map(judged(b).map((v) => [v.persona.id, v]));
  const people = judged(a).flatMap((v) => { const o = others.get(v.persona.id); return o ? [{ a: v, b: o, gap: mean(o) - mean(v) }] : []; });
  const s = stats(a), t = stats(b), back = (r: Run) => judged(r).filter((v) => v.interview!.would_return >= 4).length, [p, q] = [finalCount(a), finalCount(b)];
  const sure: { of?: number[] } = among([a, b], [judged(a).length, judged(b).length]);
  return {
    rows, people, close: Math.abs(x.overall - y.overall) < CLOSE,
    counts: [
      { title: "Understood what it is for", a: grasped(a).length, b: grasped(b).length, ...sure }, { title: "Left because something was hard", a: s.friction, b: t.friction },
      { title: versusWords(a).again, a: back(a), b: back(b), ...sure }, { title: p.title, a: p.n, b: q.n },
    ], of: [s.visitors, t.visitors] as const, preferred: [people.filter((p) => p.gap <= -0.5).length, people.filter((p) => p.gap >= 0.5).length] as const,
  };
}

const hard = (r: Run, name: string) => `<div><h3>${e(name)}</h3>${r.analysis!.findings.length ? `<ol>${r.analysis!.findings.slice(0, 5).map((f) => `<li><b>${e(f.title)}</b><small>${title("severity", f.severity)}, ${f.visitors.length} of ${completed(r).length} ${reportWords(r).many}</small></li>`).join("")}</ol>` : "<p>No problems stood out.</p>"}</div>`;
const works = (r: Run, name: string) => `<div><h3>${e(name)}</h3>${r.analysis!.strengths.length ? `<ul>${r.analysis!.strengths.slice(0, 4).map((f) => `<li><b>${e(f.title)}</b><small>${e(f.detail)}</small></li>`).join("")}</ul>` : "<p>Nothing stood out.</p>"}</div>`;

/** The comparison as part of a page. */
export function versusFigures(a: Run, b: Run, relation: Relation, from?: FaceSource) {
  const v = versus(a, b);
  if (!v) return "";
  const [p, q] = sideNames(a, b, relation), w = versusWords(a, relation), key = `<ul class=rf-key><li><i class=rf-a></i>${e(p)}</li><li><i class=rf-b></i>${e(q)}</li></ul>`, [x, y] = [scorecard(a)!, scorecard(b)!], n = v.people.length;
  const verdict = v.close ? "Too close to call" : `${x.overall > y.overall ? p : q} graded higher`;
  const lead = n ? `${v.preferred[0]} of ${n} ${w.many} rated ${p} higher, ${v.preferred[1]} rated ${q} higher, and ${n - v.preferred[0] - v.preferred[1]} saw little difference.` : `No ${w.one} finished both sides.`;
  const side = (r: Run, name: string, c: typeof x) => `<div>${dial(c.letter, c.overall)}<div><h2>${e(name)}</h2><p class=rf-note>${e(w.under(r))}</p><p>${e(r.analysis!.headline)}</p></div></div>`;
  const rows = v.rows.map((r) => `<div><span>${e(r.title)}</span><span class=rf-scale><i class="rf-span rf-mid" style="left:${pct(Math.min(r.a, r.b))};width:${pct(Math.abs(r.a - r.b))}"></i><i class=rf-a style="left:${pct(r.a)}"></i><i class=rf-b style="left:${pct(r.b)}"></i></span><span class=rf-score>${whole(r.a)} · ${whole(r.b)}</span></div>`).join("");
  const heads = `<tr><th></th><th>${e(p)}</th><th>${e(q)}</th></tr>`, counts = v.counts.map((c) => `<tr><th>${e(c.title)}</th><td>${c.a} of ${(c.of ?? v.of)[0]}</td><td>${c.b} of ${(c.of ?? v.of)[1]}</td></tr>`).join("");
  const people = v.people.map((r) => `<tr><th><span class=rf-who>${portrait(r.a.persona, from, "rf-small-face")}<span>${e(r.a.persona.name)}<small>${r.a.persona.age}, ${e(r.a.persona.occupation)}</small></span></span></th>${[r.a, r.b].map((o, i) => `<td${(i === 0 ? r.gap <= -0.5 : r.gap >= 0.5) ? " class=rf-more" : ""}><b>${one(mean(o))}</b><small>${e(title("leave", o.leaveReason))}</small></td>`).join("")}</tr>`).join("");
  return `<header class=rf-versus><h1>${e(verdict)}</h1><p class=rf-lead>${e(lead)}</p><div class=rf-sides>${side(a, p, x)}${side(b, q, y)}</div><p class=rf-note>${w.note(2) ?? `The same visitors tried both${relation === "versions" ? " versions" : " websites"}. They are simulated, and grades move a few points between tests, so treat a small gap as a tie. This shows what each side makes hard. It doesn’t say which one real people will buy from.`}</p></header>`
    // An email's sides start with what its readers did in the inbox, which ends with what simulated readers can't tell.
    + inboxVersusFigures([a, b], [p, q], from)
    + block("Grades side by side", "From 0 to 100.", `<div class="rf-changes rf-both">${rows}</div>${key}`)
    + block(`What ${w.many} did`, "", `<table class=rf-table>${heads}${counts}</table>`)
    + (people ? block(w.byOne, w.marks, `<table class=rf-table>${heads}${people}</table>`) : "")
    + block("What was hard", "The most serious problems on each side.", `<div class=rf-two>${hard(a, p)}${hard(b, q)}</div>`, "rf-lists") + block("What worked", "", `<div class=rf-two>${works(a, p)}${works(b, q)}</div>`, "rf-lists");
}
export const versusCss = `.rf-versus h1{font-size:30px;font-weight:700;line-height:1.15;margin:0 0 8px;text-wrap:balance;overflow-wrap:anywhere}.rf-sides{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(300px,100%),1fr));gap:28px;margin:22px 0 14px}.rf-sides>div{display:flex;gap:20px;align-items:center}.rf-sides h2{margin:0;font-size:17px;font-weight:650;overflow-wrap:anywhere}.rf-sides .rf-note{margin:0 0 6px;overflow-wrap:anywhere}
.rf i.rf-a,.rf i.rf-b{width:14px;height:14px;border-radius:50%;box-sizing:border-box;flex:none;display:inline-block}.rf i.rf-a{background:var(--accent);border:3px solid var(--accent)}.rf i.rf-b{background:var(--bg);border:3px solid var(--text)}.rf-both .rf-scale>i.rf-a,.rf-both .rf-scale>i.rf-b{position:absolute;top:50%;transform:translate(-50%,-50%);z-index:1}
.rf-table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}.rf-table th,.rf-table td{text-align:left;padding:9px 14px 9px 0;border-bottom:1px solid var(--line);vertical-align:top;font-weight:400}.rf-table th:first-child{width:44%}.rf-table tr:first-child th{color:var(--muted);font-size:12.5px;overflow-wrap:anywhere}.rf-table small{display:block;color:var(--muted)}.rf-table b{font-weight:500}.rf-table .rf-more b{font-weight:750}.rf-table .rf-who{display:flex;gap:10px;align-items:center}
.rf-lists h3{font-size:15px;margin:0 0 8px;overflow-wrap:anywhere}.rf-lists ol,.rf-lists ul{margin:0;padding:0 0 0 20px;display:grid;gap:10px}.rf-lists ol{list-style:decimal}.rf-lists ul{list-style:disc}.rf-lists small{display:block;color:var(--muted)}`;

/** A page about two tests or more as a file of its own, with the team's branding. `named` is its title after climbOS or the company. */
export function pairFile(a: Run, named: string, body: string, brand?: Brand | null) {
  const color = brand && /^#[0-9a-fA-F]{6}$/.test(brand.color) ? `:root{--accent:light-dark(${brand.color},color-mix(in oklab,${brand.color} 55%,#fff));--wash:${brand.color}}` : "";
  const top = brand ? `<div class=brand>${brand.logo ? `<img alt="${e(brand.company)}" src="${e(brand.logo)}">` : `<b>${e(brand.company)}</b>`}</div>` : "", foot = brand ? [brand.footer || brand.company, brand.website].filter(Boolean).map(e).join(" · ") : `Made with climbOS · © ${new Date(a.date).getUTCFullYear()} Space Cherries LLC. All rights reserved.`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><title>${e(`${brand?.company ?? "climbOS"}${named}`)}</title><style>${vars}${figureCss}${pageCss}${versusCss}${versusManyCss}${color}</style></head><body><main class=rf>${top}${body}<footer>${foot}</footer></main></body></html>`;
}
/** The comparison as a file of its own. */
export function versusHtml(a: Run, b: Run, relation: Relation, o: { brand?: Brand | null; face?: FaceSource; /** More competitors, in order. */ more?: Run[] } = {}) {
  const all = o.more?.length ? [a, b, ...o.more] : null;
  return pairFile(a, ` comparison: ${all ? all.map(nameOf).join(", ") : sideNames(a, b, relation).join(" and ")}`, all ? versusManyFigures(all, o.face, relation) : versusFigures(a, b, relation, o.face), o.brand);
}

/** Three or four sites at once: your website first, then up to three competitors, seen by the same visitors. Or an email's original subject line and two options. */
export function versusMany(all: Run[], relation: Relation = "competitor") {
  const cards = all.map((r) => scorecard(r));
  if (all.length < 2 || cards.some((c) => !c) || all.some((r) => !r.analysis)) return null;
  const names = sideNames(all[0]!, all[1]!, relation, all.slice(2)), first = cards[0]!, finals = all.map(finalCount);
  const rows = [{ title: "Overall", values: cards.map((c) => c!.overall) }, ...first.scores.flatMap((s) => { const v = cards.map((c) => c!.scores.find((t) => t.id === s.id)?.value); return v.every((x) => x !== undefined) ? [{ title: s.title, values: v as number[] }] : []; })];
  const byPerson = all.map((r) => new Map(judged(r).map((v) => [v.persona.id, v])));
  const people = judged(all[0]!).flatMap((v) => { const each = byPerson.map((m) => m.get(v.persona.id)); return each.every(Boolean) ? [{ person: v.persona, visits: each as Visit[], means: (each as Visit[]).map(mean) }] : []; });
  const order = cards.map((c, i) => ({ i, g: c!.overall })).sort((a, b) => b.g - a.g), back = (r: Run) => judged(r).filter((v) => v.interview!.would_return >= 4).length;
  const sure: { of?: number[] } = among(all, all.map((r) => judged(r).length));
  return {
    names, rows, people, close: order.length > 1 && order[0]!.g - order[1]!.g < CLOSE, best: order[0]!.i, of: all.map((r) => completed(r).length),
    counts: [
      { title: "Understood what it is for", values: all.map((r) => grasped(r).length), ...sure }, { title: "Left because something was hard", values: all.map((r) => stats(r).friction), fewer: true },
      { title: versusWords(all[0]!, relation).again, values: all.map(back), ...sure }, { title: finals[0]!.title, values: finals.map((f) => f.n) },
    ],
    /** How many visitors rated each site the highest of all, by a clear half point. */
    favourite: all.map((_, i) => people.filter((p) => p.means.every((m, j) => j === i || p.means[i]! - m >= 0.5)).length),
  };
}
export function versusManyFigures(all: Run[], from?: FaceSource, relation: Relation = "competitor") {
  const v = versusMany(all, relation);
  if (!v) return "";
  const w = versusWords(all[0]!, relation), versions = relation === "versions";
  const cards = all.map((r) => scorecard(r)!), n = v.people.length, best = (values: number[], fewer = false) => { const top = fewer ? Math.min(...values) : Math.max(...values); return values.filter((x) => x === top).length === 1 ? values.indexOf(top) : -1; };
  const verdict = v.close ? "Too close to call" : `${v.names[v.best]!} graded highest`;
  const lead = !n ? (w.site ? "No visitor finished every site." : `No ${w.one} finished every side.`) : v.favourite.every((f) => !f) ? `None of the ${n} ${w.many} who ${w.inbox ? "read" : "tried"} all ${all.length} rated one clearly highest.` : `Of ${n} ${w.many} who ${w.inbox ? "read" : "tried"} all ${all.length}: ${v.names.flatMap((name, i) => (v.favourite[i] ? [`${v.favourite[i]} rated ${name} highest`] : [])).join(", ")}.`;
  const heads = `<tr><th></th>${v.names.map((x, i) => `<th>${e(x)}${i || versions ? "" : " <small>yours</small>"}</th>`).join("")}</tr>`;
  const cell = (text: string, top: boolean) => `<td${top ? " class=rf-more" : ""}>${text}${top ? " <small>best</small>" : ""}</td>`;
  const grades = v.rows.map((r) => { const b = best(r.values); return `<tr><th>${e(r.title)}</th>${r.values.map((x, i) => cell(`<b>${whole(x)}</b>`, i === b)).join("")}</tr>`; }).join("");
  const counts = v.counts.map((c) => { const b = best(c.values, c.fewer); return `<tr><th>${e(c.title)}</th>${c.values.map((x, i) => cell(`${x} of ${(("of" in c && c.of) || v.of)[i]}`, i === b)).join("")}</tr>`; }).join("");
  const people = v.people.map((p) => { const b = best(p.means); return `<tr><th><span class=rf-who>${portrait(p.person, from, "rf-small-face")}<span>${e(p.person.name)}<small>${p.person.age}, ${e(p.person.occupation)}</small></span></span></th>${p.visits.map((o, i) => cell(`<b>${one(p.means[i]!)}</b><small>${e(title("leave", o.leaveReason))}</small>`, i === b)).join("")}</tr>`; }).join("");
  const sides = all.map((r, i) => `<div>${dial(cards[i]!.letter, cards[i]!.overall)}<div><h2>${e(v.names[i]!)}</h2><p class=rf-note>${e(w.under(r))}</p><p>${e(r.analysis!.headline)}</p></div></div>`).join("");
  return `<header class=rf-versus><h1>${e(verdict)}</h1><p class=rf-lead>${e(lead)}</p><div class=rf-sides>${sides}</div><p class=rf-note>${w.note(all.length) ?? "The same visitors tried every website. They are simulated, and grades move a few points between tests, so treat a small gap as a tie. This shows what each site makes hard. It doesn’t say which would sell more."}</p></header>`
    + inboxVersusFigures(all, v.names, from)
    + block("Grades side by side", "From 0 to 100. The best in each row is marked.", `<div class=rf-wide><table class="rf-table rf-many">${heads}${grades}</table></div>`)
    + block(`What ${w.many} did`, "", `<div class=rf-wide><table class="rf-table rf-many">${heads}${counts}</table></div>`)
    + (people ? block(w.byOne, w.marks, `<div class=rf-wide><table class="rf-table rf-many">${heads}${people}</table></div>`) : "")
    + block("What was hard", `The most serious problems on each ${w.site ? "site" : "side"}.`, `<div class=rf-n>${all.map((r, i) => hard(r, v.names[i]!)).join("")}</div>`, "rf-lists") + block("What worked", "", `<div class=rf-n>${all.map((r, i) => works(r, v.names[i]!)).join("")}</div>`, "rf-lists");
}
export const versusManyCss = `.rf-wide{overflow-x:auto}.rf-many th:first-child{width:auto;min-width:11em}.rf-many td small{font-size:12px}.rf-n{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(220px,100%),1fr));gap:24px}`;
