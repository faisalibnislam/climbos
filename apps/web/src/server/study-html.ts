// The combined report of an audience test as one page without scripts: for the export and the shared link.
import "server-only";
import type { Weight } from "@climbos/cloud/audiences";
import { reachOf } from "@climbos/cloud/audiences";
import { brandParts, escapeHtml as e, figureCss, letter, lookOn, pageCss, standAlone, title, vars, whole, withoutRivals, type Brand } from "@climbos/engine";
import { AUDIENCE_HEX, differences, findingsOf, gradeOf, insteadOfGrade, lead, leaving, leftWords, manyOf, matrix, missingOf, noGradeSaid, overallOf, type Part } from "@/lib/study";
import { studySummary } from "@/lib/study-summary";

const css = `${vars}${pageCss}
h1{font-size:26px;line-height:1.25;margin:0}h2{font-size:18px;margin:0 0 10px}.sub{color:var(--muted);margin:4px 0 0}
section{margin-top:32px}.dot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:7px;vertical-align:baseline}
.grade{display:flex;align-items:baseline;gap:12px;margin:16px 0 6px}.grade b{font-size:40px;line-height:1}.grade span{font-size:20px;color:var(--muted)}
.bars{display:grid;gap:8px;margin-top:12px}.bar{display:grid;grid-template-columns:minmax(0,180px) minmax(0,1fr) 70px;gap:12px;align-items:center}.bar i{display:block;height:8px;border-radius:6px;background:var(--line)}.bar i s{display:block;height:100%;border-radius:6px}.bar em{font-style:normal;text-align:right}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th,td{text-align:left;padding:6px 10px 6px 0;border-bottom:1px solid var(--line);vertical-align:top}th{font-size:12px;color:var(--muted);font-weight:500}
ul.plain{list-style:none;margin:0;padding:0;display:grid;gap:10px}.tag{font-size:12px;border:1px solid var(--line);border-radius:6px;padding:1px 6px;margin-left:6px;color:var(--muted)}
article{padding:14px 0;border-top:1px solid var(--line)}article h3{margin:4px 0}.reach{font-size:13px;color:var(--muted);display:flex;flex-wrap:wrap;gap:4px 14px}
.brand{display:flex;align-items:center;gap:10px;margin-bottom:20px}.brand img{max-height:32px}
.five th{width:9em;font-size:14px;font-weight:600}.five ol{margin:0;padding-left:18px}
@media print{section{break-inside:avoid}}`;

/** In a look this page stands in the frame of the reports. Both name some things alike, such as a dot, so here they are as this page has them. */
const inLook = `.rf h1{font-size:30px;line-height:1.2;letter-spacing:-.02em;overflow-wrap:anywhere}.rf h2{font-size:20px;line-height:1.25;margin:0 0 10px}.rf h3{margin:4px 0}.rf .sub{margin:4px 0 0}.rf .grade b{font-weight:680}.rf .five ol{list-style:decimal;padding-left:18px}.rf .five tr:first-child th{font-size:14px;font-weight:600;vertical-align:top}.rf .dot{position:static;width:9px;height:9px;margin:0 7px 0 0;border:0;box-shadow:none}.rf th,.rf td{overflow-wrap:break-word}.rf .fix{margin:10px 0 0}.rf .reach{margin:4px 0 6px}.rf table{margin:0}
@media(max-width:720px){section:has(>table){overflow-x:auto}.bars .bar{grid-template-columns:minmax(0,1fr) auto}.bars .bar i{grid-column:1/-1;grid-row:2}}`;

/** The five lines a manager reads first. */
function five(parts: Part[], merged: ReturnType<typeof findingsOf>, overall: number | null) {
  const x = studySummary(parts, merged);
  if (!x) return "";
  const rows: [string, string][] = [
    ["Grade", overall === null ? e(noGradeSaid(parts)) : `<b>${letter(overall)}</b>, ${whole(overall)} of 100 for all audiences.${x.weakest ? ` Lowest: ${e(x.weakest.name)}, ${whole(x.weakest.grade)}.` : ""}`],
    ["Top problems", x.problems.length ? `<ol>${x.problems.map((p) => `<li>${e(p.title)} <span class=muted>${p.hit} of ${p.of}</span></li>`).join("")}</ol>` : "No problems stood out."],
    ["Best thing", x.best ? `${e(x.best.title)}. <span class=muted>${e(x.best.detail)}${x.best.audience ? ` (${e(x.best.audience)})` : ""}</span>` : "Nothing stood out."],
    ["Do first", x.first ? `${e(x.first.title)}${x.first.fix === null ? "" : ` <span class=muted>${e(x.first.fix)}</span>`}` : "Nothing urgent."],
    [x.people.who, x.people.line],
  ];
  return `<section><h2>In five lines</h2><table class=five>${rows.map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join("")}</table></section>`;
}

export function studyHtml(named: Part[], o: { host: string; weight: Weight; matching: string[][] | null; brand: Brand | null; date: string; timeZone?: string }) {
  // A file or a shared page can go anywhere, so it names no other business.
  const parts = named.map((p) => ({ ...p, run: withoutRivals(p.run) }));
  const color = (n: number) => AUDIENCE_HEX[n % AUDIENCE_HEX.length]!, dot = (n: number) => `<span class=dot style="background:${color(n)}"></span>`;
  const overall = overallOf(parts, o.weight), merged = findingsOf(parts, o.weight, o.matching), gaps = differences(parts), rows = matrix(parts), leave = leaving(parts), who = manyOf(parts), counted = insteadOfGrade(parts);
  const when = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: o.timeZone ?? "UTC" }).format(new Date(o.date));
  const head = (first: string) => `<tr><th>${first}</th>${parts.map((p, n) => `<th>${dot(n)}${e(p.name)}</th>`).join("")}</tr>`;
  const reach = (m: (typeof merged)[number]) => `<p class=reach>${parts.map((p, n) => `<span>${dot(n)}${e(p.name)} ${m.reach[n]!.hit}/${m.reach[n]!.of}</span>`).join("")}</p>`;
  const { brand } = o, look = lookOn(brand), called = `${o.host}: ${parts.length} audiences`, own = brandParts(brand, { beside: called, made: "" });
  const body = [
    look ? own.intro : brand ? `<div class=brand>${brand.logo ? `<img alt="" src="${brand.logo}">` : ""}<b>${e(brand.company)}</b></div>` : "",
    `<h1>${e(called)}</h1><p class=sub>${e(when)} · ${o.weight === "equal" ? "Each audience counts the same" : `Weighted by number of ${who}`}</p>`,
    `<section><div class=grade>${counted ? `<b>${counted.n} of ${counted.of}</b><span>${e(counted.title)}</span>` : overall === null ? "<span>No grade</span>" : `<b>${whole(overall)}</b><span>${letter(overall)}</span>`}</div><div class=bars>${parts.map((p, n) => { const g = gradeOf(p), c = counted?.each[n]; return `<div class=bar><span>${dot(n)}${e(p.name)}</span><i><s style="width:${c ? Math.round((c.n / Math.max(1, c.of)) * 100) : g ?? 0}%;background:${color(n)}"></s></i><em>${c ? `${c.n} of ${c.of}` : g === null ? "No grade" : `${whole(g)} ${letter(g)}`}</em></div>`; }).join("")}</div></section>`,
    five(parts, merged, overall),
    `<section><h2>Where they differ</h2>${gaps.length ? `<ul class=plain>${gaps.map((d) => `<li>${e(d.text)}<span class=tag>${d.gap.likely ? "Likely real" : "Could be chance"}</span></li>`).join("")}</ul>` : `<p class=muted>No gaps big enough to show. A gap shows when both audiences have at least 5 ${who} who finished and are more than 5 points apart.</p>`}</section>`,
    `<section><h2>Audiences side by side</h2><table>${head("Measure")}${rows.map((r) => `<tr><td>${e(r.measure.title)}</td>${r.cells.map((c) => `<td>${e(c.text)}</td>`).join("")}</tr>`).join("")}</table></section>`,
    leave.length ? `<section><h2>${e(leftWords(parts).heading)}</h2><table>${head("Reason")}${leave.map((r) => `<tr><td>${e(r.title)}</td>${r.counts.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</table></section>` : "",
    `<section><h2>Problems</h2>${merged.length ? merged.map((m) => { const f = lead(m).finding; return `<article><p class=muted>${e(title("severity", m.severity))} · ${Math.round(reachOf(m.reach, o.weight) * 100)}% reached</p><h3>${e(f.title)}</h3>${reach(m)}<p>${e(f.detail)}</p><p class=fix><b>Fix</b>${e(f.recommendation)}</p></article>`; }).join("") : "<p class=muted>No problems stood out.</p>"}</section>`,
    `<p class="caution">${missingOf(parts) ? `${e(missingOf(parts)!)} ` : ""}${e(who.charAt(0).toUpperCase() + who.slice(1))} are simulated. They are good for finding problems, not for predicting sales or sign-ups, and differences between audiences can come from the AI model’s assumptions about people.</p>`,
    look ? `${own.button}<footer>${own.foot}</footer>` : brand?.footer ? `<footer>${e(brand.footer)}</footer>` : "",
  ].join("");
  if (look) return standAlone(called, `${vars}${figureCss}${css.slice(vars.length)}${inLook}`, `<body class=rp>${own.bar}<main class=rf>${body}</main></body>`, own);
  return `<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><meta http-equiv=Content-Security-Policy content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">${own.meta(called)}<title>${e(called)}</title><style>${css}</style><body class=rf><main>${body}</main>`;
}
