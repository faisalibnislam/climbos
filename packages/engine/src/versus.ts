// Two tests side by side: a website and a competitor, or two versions of one website, seen by the same visitors.
// Every number is counted from the visits. Only visitors who finished both sides are compared one to one.
import { block, dial, escapeHtml as e, figureCss, one, pct, portrait, vars, whole, type FaceSource } from "./figures.ts";
import { pageCss, type Brand } from "./report.ts";
import { scorecard, stats } from "./scoring.ts";
import { completed, hostOf, title, type Run, type Visit } from "./types.ts";

export type Relation = "competitor" | "versions";
export const sideNames = (a: Run, b: Run, relation: Relation): [string, string] => (relation === "versions" ? ["Version A", "Version B"] : [hostOf(a.setup.url), hostOf(b.setup.url)]);
/** Grades move about this much between two tests of the same thing, so a smaller gap says nothing. */
const CLOSE = 8;

const mean = (v: Visit) => { const i = v.interview!; return (i.clarity + i.ease + i.trust + i.would_return) / 4; };
export function versus(a: Run, b: Run) {
  const [x, y] = [scorecard(a), scorecard(b)];
  if (!x || !y || !a.analysis || !b.analysis) return null;
  const rows = [{ title: "Overall", a: x.overall, b: y.overall }, ...x.scores.flatMap((s) => { const o = y.scores.find((t) => t.id === s.id); return o ? [{ title: s.title, a: s.value, b: o.value }] : []; })];
  const others = new Map(completed(b).map((v) => [v.persona.id, v]));
  const people = completed(a).flatMap((v) => { const o = others.get(v.persona.id); return o ? [{ a: v, b: o, gap: mean(o) - mean(v) }] : []; });
  const s = stats(a), t = stats(b), back = (r: Run) => completed(r).filter((v) => v.interview!.would_return >= 4).length;
  return {
    rows, people, close: Math.abs(x.overall - y.overall) < CLOSE,
    counts: [
      { title: "Understood what it is for", a: a.analysis.understood.length, b: b.analysis.understood.length }, { title: "Left because something was hard", a: s.friction, b: t.friction },
      { title: "Would come back", a: back(a), b: back(b) }, { title: "Pressed a final button", a: s.reachedFinal, b: t.reachedFinal },
    ], of: [s.visitors, t.visitors] as const, preferred: [people.filter((p) => p.gap <= -0.5).length, people.filter((p) => p.gap >= 0.5).length] as const,
  };
}

const hard = (r: Run, name: string) => `<div><h3>${e(name)}</h3>${r.analysis!.findings.length ? `<ol>${r.analysis!.findings.slice(0, 5).map((f) => `<li><b>${e(f.title)}</b><small>${title("severity", f.severity)}, ${f.visitors.length} of ${completed(r).length} visitors</small></li>`).join("")}</ol>` : "<p>No problems stood out.</p>"}</div>`;
const works = (r: Run, name: string) => `<div><h3>${e(name)}</h3>${r.analysis!.strengths.length ? `<ul>${r.analysis!.strengths.slice(0, 4).map((f) => `<li><b>${e(f.title)}</b><small>${e(f.detail)}</small></li>`).join("")}</ul>` : "<p>Nothing stood out.</p>"}</div>`;

/** The comparison as part of a page. */
export function versusFigures(a: Run, b: Run, relation: Relation, from?: FaceSource) {
  const v = versus(a, b);
  if (!v) return "";
  const [p, q] = sideNames(a, b, relation), key = `<ul class=rf-key><li><i class=rf-a></i>${e(p)}</li><li><i class=rf-b></i>${e(q)}</li></ul>`, [x, y] = [scorecard(a)!, scorecard(b)!], n = v.people.length;
  const verdict = v.close ? "Too close to call" : `${x.overall > y.overall ? p : q} graded higher`;
  const lead = n ? `${v.preferred[0]} of ${n} visitors rated ${p} higher, ${v.preferred[1]} rated ${q} higher, and ${n - v.preferred[0] - v.preferred[1]} saw little difference.` : "No visitor finished both sides.";
  const side = (r: Run, name: string, c: typeof x) => `<div>${dial(c.letter, c.overall)}<div><h2>${e(name)}</h2><p class=rf-note>${e(r.setup.url)}</p><p>${e(r.analysis!.headline)}</p></div></div>`;
  const rows = v.rows.map((r) => `<div><span>${e(r.title)}</span><span class=rf-scale><i class="rf-span rf-mid" style="left:${pct(Math.min(r.a, r.b))};width:${pct(Math.abs(r.a - r.b))}"></i><i class=rf-a style="left:${pct(r.a)}"></i><i class=rf-b style="left:${pct(r.b)}"></i></span><span class=rf-score>${whole(r.a)} · ${whole(r.b)}</span></div>`).join("");
  const heads = `<tr><th></th><th>${e(p)}</th><th>${e(q)}</th></tr>`, counts = v.counts.map((c) => `<tr><th>${e(c.title)}</th><td>${c.a} of ${v.of[0]}</td><td>${c.b} of ${v.of[1]}</td></tr>`).join("");
  const people = v.people.map((r) => `<tr><th><span class=rf-who>${portrait(r.a.persona, from, "rf-small-face")}<span>${e(r.a.persona.name)}<small>${r.a.persona.age}, ${e(r.a.persona.occupation)}</small></span></span></th>${[r.a, r.b].map((o, i) => `<td${(i === 0 ? r.gap <= -0.5 : r.gap >= 0.5) ? " class=rf-more" : ""}><b>${one(mean(o))}</b><small>${e(title("leave", o.leaveReason))}</small></td>`).join("")}</tr>`).join("");
  return `<header class=rf-versus><h1>${e(verdict)}</h1><p class=rf-lead>${e(lead)}</p><div class=rf-sides>${side(a, p, x)}${side(b, q, y)}</div><p class=rf-note>The same visitors tried both${relation === "versions" ? " versions" : " websites"}. They are simulated, and grades move a few points between tests, so treat a small gap as a tie. This shows what each side makes hard. It doesn’t say which one real people will buy from.</p></header>`
    + block("Grades side by side", "From 0 to 100.", `<div class="rf-changes rf-both">${rows}</div>${key}`)
    + block("What visitors did", "", `<table class=rf-table>${heads}${counts}</table>`)
    + (people ? block("Visitor by visitor", "The average of their marks for clarity, ease, trust and coming back, out of 5, and why they left.", `<table class=rf-table>${heads}${people}</table>`) : "")
    + block("What was hard", "The most serious problems on each side.", `<div class=rf-two>${hard(a, p)}${hard(b, q)}</div>`, "rf-lists") + block("What worked", "", `<div class=rf-two>${works(a, p)}${works(b, q)}</div>`, "rf-lists");
}
export const versusCss = `.rf-versus h1{font-size:30px;font-weight:700;line-height:1.15;margin:0 0 8px;text-wrap:balance;overflow-wrap:anywhere}.rf-sides{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(300px,100%),1fr));gap:28px;margin:22px 0 14px}.rf-sides>div{display:flex;gap:20px;align-items:center}.rf-sides h2{margin:0;font-size:17px;font-weight:650;overflow-wrap:anywhere}.rf-sides .rf-note{margin:0 0 6px;overflow-wrap:anywhere}
.rf i.rf-a,.rf i.rf-b{width:14px;height:14px;border-radius:50%;box-sizing:border-box;flex:none;display:inline-block}.rf i.rf-a{background:var(--accent);border:3px solid var(--accent)}.rf i.rf-b{background:var(--bg);border:3px solid var(--text)}.rf-both .rf-scale>i.rf-a,.rf-both .rf-scale>i.rf-b{position:absolute;top:50%;transform:translate(-50%,-50%);z-index:1}
.rf-table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}.rf-table th,.rf-table td{text-align:left;padding:9px 14px 9px 0;border-bottom:1px solid var(--line);vertical-align:top;font-weight:400}.rf-table th:first-child{width:44%}.rf-table tr:first-child th{color:var(--muted);font-size:12.5px;overflow-wrap:anywhere}.rf-table small{display:block;color:var(--muted)}.rf-table b{font-weight:500}.rf-table .rf-more b{font-weight:750}.rf-table .rf-who{display:flex;gap:10px;align-items:center}
.rf-lists h3{font-size:15px;margin:0 0 8px;overflow-wrap:anywhere}.rf-lists ol,.rf-lists ul{margin:0;padding:0 0 0 20px;display:grid;gap:10px}.rf-lists ol{list-style:decimal}.rf-lists ul{list-style:disc}.rf-lists small{display:block;color:var(--muted)}`;

/** The comparison as a file of its own. */
export function versusHtml(a: Run, b: Run, relation: Relation, o: { brand?: Brand | null; face?: FaceSource } = {}) {
  const { brand } = o, color = brand && /^#[0-9a-fA-F]{6}$/.test(brand.color) ? `:root{--accent:light-dark(${brand.color},color-mix(in oklab,${brand.color} 55%,#fff));--wash:${brand.color}}` : "";
  const top = brand ? `<div class=brand>${brand.logo ? `<img alt="${e(brand.company)}" src="${e(brand.logo)}">` : `<b>${e(brand.company)}</b>`}</div>` : "", foot = brand ? [brand.footer || brand.company, brand.website].filter(Boolean).map(e).join(" · ") : `Made with climbOS · © ${new Date(a.date).getUTCFullYear()} Space Cherries LLC. All rights reserved.`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><title>${e(`${brand?.company ?? "climbOS"} comparison: ${sideNames(a, b, relation).join(" and ")}`)}</title><style>${vars}${figureCss}${pageCss}${versusCss}${color}</style></head><body><main class=rf>${top}${versusFigures(a, b, relation, o.face)}<footer>${foot}</footer></main></body></html>`;
}
