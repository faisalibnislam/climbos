// The report as slides: one self-contained page, a 16:9 slide per screen. It scrolls slide by slide on screen
// and prints one slide per page, so "Print to PDF" in any browser makes a deck. No scripts, nothing fetched.
import { grasped, judged, noGrade, unnoticed } from "./ad.ts";
import { dial, escapeHtml as e, ofJudged, plural, portrait, reportWords, vars, whole, type FaceSource } from "./figures.ts";
import { type Brand, brandParts, partsInOrder, standAlone } from "./brand-page.ts";
import { FROM_AD, method, REPORT_PARTS, type ReportPart } from "./report.ts";
import { scorecard, stats, technical } from "./scoring.ts";
import { countedIn, countedSlides, factsOf, withoutRivals } from "./counted.ts";
import { battleFacts, battleSlides } from "./battle-report.ts";
import { copySaid } from "./saved.ts";
import { stayingFigure } from "./staying.ts";
import { addressOf, completed, headName, title, type Run, type Severity } from "./types.ts";

export type SlideOptions = { brand?: Brand | null; face?: FaceSource; timeZone?: string; parts?: readonly ReportPart[]; /** The visitors came from an ad: the first slide says so. */ fromAd?: boolean;
  /** A data: address for a finding's screenshot, or "" without one. */ picture?: (name: string) => string };

const SEVERITY: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3 };

export function slidesHtml(named: Run, o: SlideOptions = {}): string {
  // Slides are shown to others, so they name no other business.
  const run = withoutRivals(named), counted = countedIn(run);
  const { brand } = o, a = run.analysis, done = completed(run), n = done.length, name = headName(run), maker = brand?.company ?? "climbOS";
  const shows = (p: ReportPart) => !o.parts || o.parts.includes(p), card = scorecard(run), s = stats(run);
  const day = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: o.timeZone ?? "UTC" }).format(new Date(run.date));
  const slides: string[] = [], w = reportWords(run), battle = run.setup.battle !== undefined, who = w.hides || w.inbox || w.parts || battle ? w.many : "visitors";
  const slide = (heading: string, body: string, cls = "") => slides.push(`<section class="slide ${cls}"><h2>${e(heading)}</h2><div class=body>${body}</div></section>`);
  const own = brandParts(brand, { slides: true, made: "Made with climbOS" });
  // Each part's slides on their own, since a team may order them.
  const drawn: Partial<Record<ReportPart, string[]>> = {}, end = (p: ReportPart) => { drawn[p] = slides.splice(0); };

  const cover = `<section class="slide cover">${own.head}<p class=kicker>${w.Thing}${battle ? "" : " test"}</p><h1>${e(name)}</h1><p class=meta>${addressOf(run) ? `${e(addressOf(run))}<br>` : ""}${day} · ${plural(n, w.simulated)}</p>${copySaid(run) ? `<p class=meta>${e(copySaid(run)!)}</p>` : ""}${card ? dial(card.letter, card.overall) : noGrade(run) ? `<p class=meta>${noGrade(run)}</p>` : ""}${o.fromAd ? `<p class=meta>${e(FROM_AD)}</p>` : ""}</section>`;
  if (own.intro) slide("Introduction", own.intro);
  const opening = slides.splice(0);

  if (a && shows("overview")) {
    const left = s.friction, able = judged(run), few = unnoticed(run), returning = able.filter((v) => (v.interview?.would_return ?? 0) >= 4).length;
    slide("The verdict", `<p class=lead>${e(a.headline)}</p><p>${e(a.summary)}</p>${few ? `<p><b>${e(few.advice)}</b></p>` : ""}<div class=figures>${(battle ? battleFacts(run).map(([v, t]) => [v, e(t)]) : counted ? factsOf(run).map((f) => [`${f.n} of ${f.of}`, f.says]) : [...(able.length ? [[`${grasped(run).length} ${ofJudged(run)}`, w.got]] : []), [`${left} of ${n}`, w.parts ? "stopped because something put them off" : "left because of a problem"], ...(able.length ? [[`${returning} ${ofJudged(run)}`, w.back]] : [])]).map(([v, t]) => `<div><b>${v}</b><span>${t}</span></div>`).join("")}</div>`);
    const stayed = stayingFigure(run, o.face, true, true, (name) => o.picture?.(name) || undefined);
    if (stayed) slide("Who stayed", `<div class=rf>${stayed}</div>`);
    for (const s of battle ? battleSlides(run) : countedSlides(run, "shared")) slide(s.heading, s.body);
    if (card) slide("Grade by area", `<table class=grades>${card.scores.map((x) => `<tr><th>${e(x.title)}</th><td><span class=bar><i style="width:${Math.round(x.value)}%"></i></span></td><td class=num>${x.letter} · ${whole(x.value)}</td></tr>`).join("")}</table><p class=note>${e(maker)} counts the numbers from what ${who} did and said.</p>`);
  }
  end("overview");
  if (a && shows("findings")) {
    const top = [...a.findings].sort((x, y) => (SEVERITY[x.severity] ?? 9) - (SEVERITY[y.severity] ?? 9) || y.visitors.length - x.visitors.length).slice(0, 5);
    if (top.length) slide(battle ? "What to change first" : "Fix these first", `<ol class=fixes>${top.map((f) => `<li><b>${e(f.title)}</b><span class=muted>${title("severity", f.severity)} · ${f.visitors.length} of ${n} ${who} · ${f.effort} fix</span><p>${e(f.recommendation)}</p></li>`).join("")}</ol>`);
    for (const f of top.slice(0, 3)) {
      const ev = f.evidence[0], v = ev && run.visits.find((x) => x.id === ev.visitor), step = v?.steps[ev!.step], src = step?.screenshot ? o.picture?.(step.screenshot) ?? "" : "";
      const quote = step && v ? `<blockquote>“${e(step.act.comment)}”<span>${portrait(v.persona, o.face, "face")}${e(v.persona.name)}, ${v.persona.age}</span></blockquote>` : "";
      slide(f.title, `<div class="split${src ? "" : " alone"}"><div><p class=muted>${title("severity", f.severity)} · ${e(title("finding", f.area))} · ${f.visitors.length} of ${n} ${who}</p><p>${e(f.detail)}</p><p class=fix><b>Fix</b> ${e(f.recommendation)}</p>${quote}</div>${src ? `<img class="shot ${v!.device}" alt="${e(`What ${v!.persona.name} saw`)}" src="${e(src)}">` : ""}</div>`);
    }
    if (a.strengths.length) slide("What works", `<ul class=works>${a.strengths.slice(0, 5).map((x) => `<li><b>${e(x.title)}</b><p>${e(x.detail)}</p></li>`).join("")}</ul>`);
  }
  end("findings");
  if (shows("visitors")) {
    const quotes = done.flatMap((v) => (v.interview ? [{ v, text: v.interview.worst }, { v, text: v.interview.best }] : [])).filter((q) => q.text && q.text.length > 20 && q.text.length < 220).slice(0, 4);
    if (quotes.length) slide("In their words", `<div class=quotes>${quotes.map((q) => `<blockquote>“${e(q.text)}”<span>${portrait(q.v.persona, o.face, "face")}${e(q.v.persona.name)}, ${q.v.persona.age}</span></blockquote>`).join("")}</div>`);
  }
  end("visitors");
  if (run.audit && !battle && shows("technical") && !(w.parts && !run.audit.checks.some((c) => c.result !== "pass" && c.weight > 0))) {
    const score = technical(run.audit), bad = run.audit.checks.filter((c) => c.result === "fail" || (c.result === "warning" && c.weight > 0)).sort((x, y) => (x.result === "fail" ? 0 : 1) - (y.result === "fail" ? 0 : 1) || y.weight - x.weight).slice(0, 6);
    slide(w.parts ? "Checks" : "Technical checks", `${score === null ? "" : `<p class=lead>${whole(score)} of 100${w.serp || w.scene || w.parts ? "" : ` on ${plural(run.audit.pages.length, "page")}`}</p>`}${bad.length ? `<ul class=checks>${bad.map((c) => `<li class=${c.result}><b>${e(c.title)}</b> ${e(c.detail)}</li>`).join("")}</ul>` : "<p>Every graded check passed.</p>"}`);
  }
  end("technical");
  if (a?.checkWithPeople.length && shows("questions")) slide("Ask real people", `<ul class=works>${a.checkWithPeople.slice(0, 5).map((q) => `<li>${e(q)}</li>`).join("")}</ul>`);
  end("questions");
  slide("How this was made", `<p>${method(run, brand).map(e).join(" ")}</p><p class=note>${e(w.caveat ?? "The visitors are simulations. They are good at finding problems and poor at predicting how many real people will sign up or buy.")}</p>${own.button}`, "small");

  const all = [cover, ...opening, ...partsInOrder(REPORT_PARTS, brand).flatMap((p) => drawn[p] ?? []), ...slides];
  const numbered = all.map((x, i) => x.replace("</section>", () => `<footer><span>${own.foot}</span><span>${i + 1} / ${all.length}</span></footer></section>`)).join("");
  return standAlone(`${maker} slides: ${name}`, `${vars}${css}${battle ? LIGHT : ""}`, `<body>${numbered}</body>`, own);
}

/** A slide is white paper, so its colors have to stay the light ones on a dark screen. Older kinds keep their slides byte for byte, and go pale there. */
const LIGHT = ":root{color-scheme:light}";
const css = `*{box-sizing:border-box}html{scroll-snap-type:y mandatory;background:#2b2d29}body{margin:0;font:16px/1.45 Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#161815}
.slide{position:relative;width:min(100vw,177.78vh);aspect-ratio:16/9;margin:0 auto 2vh;padding:5.5% 6% 8%;background:#fff;scroll-snap-align:center;overflow:hidden;display:flex;flex-direction:column;font-size:min(1.6vw,2.85vh)}
.slide h1{font-size:3.4em;line-height:1.08;margin:.2em 0 .3em;letter-spacing:-.02em}.slide h2{font-size:2em;line-height:1.15;margin:0 0 .7em;letter-spacing:-.01em}.body{flex:1;min-height:0}.slide p{margin:0 0 .7em;max-width:62ch}
.cover{justify-content:center}.cover .kicker{color:var(--accent);font-weight:650;text-transform:uppercase;letter-spacing:.08em;font-size:.85em}.cover .meta{color:#62635f}.cover .rf-dial{position:absolute;right:7%;top:50%;transform:translateY(-50%);width:9em}.cover h1{overflow-wrap:anywhere}.cover:has(.rf-dial)>:is(h1,p){max-width:76%}
.logo{display:block;max-height:3em;max-width:14em;margin-bottom:1.5em;font-size:1.2em}
.lead{font-size:1.45em;font-weight:600;line-height:1.3}.muted,.note{color:#62635f}.note{font-size:.85em}
.figures{display:flex;gap:3em;margin-top:1.5em}.figures b{display:block;font-size:2.6em;line-height:1.1;color:var(--accent)}.figures span{color:#62635f}
.grades{width:100%;border-collapse:collapse}.grades th{text-align:left;font-weight:600;padding:.45em 1em .45em 0;width:22%}.grades td{padding:.45em 0}.grades .num{text-align:right;white-space:nowrap;width:9em;font-variant-numeric:tabular-nums}.bar{display:block;height:.7em;background:#eef0ea;border-radius:4px;overflow:hidden}.bar i{display:block;height:100%;background:var(--accent)}
.fixes{margin:0;padding-left:1.3em;display:grid;gap:.8em}.fixes b{display:block}.fixes span{display:block;font-size:.85em}.fixes p{margin:.2em 0 0}
.split{display:grid;grid-template-columns:minmax(0,1fr) 38%;grid-template-rows:minmax(0,1fr);gap:2.5em;align-items:start;height:100%}.split.alone{grid-template-columns:1fr}.shot{width:100%;max-height:100%;object-fit:contain;object-position:top;border:1px solid #dededc;border-radius:8px}.shot.phone{max-width:55%;justify-self:center}
.fix{background:#f4f5f1;border-radius:8px;padding:.6em .9em}blockquote{margin:1em 0 0;padding-left:1em;border-left:3px solid var(--accent);font-size:1.05em}blockquote span{display:flex;align-items:center;gap:.5em;margin-top:.4em;font-size:.8em;color:#62635f}
.face{width:1.8em;height:1.8em;border-radius:50%;object-fit:cover;display:inline-grid;place-items:center;background:#eef0ea;font-size:.8em}
.quotes{display:grid;grid-template-columns:1fr 1fr;gap:1.2em 2.5em}.works{margin:0;padding-left:1.2em;display:grid;gap:.7em}.works p{margin:.15em 0 0;color:#62635f}
.checks{list-style:none;margin:0;padding:0;display:grid;gap:.6em}.checks li{padding-left:1em;border-left:4px solid #b3560f}.checks li.fail{border-color:#c8385a}
.small .body{font-size:.9em}
.slide footer{position:absolute;left:6%;right:6%;bottom:4%;display:flex;justify-content:space-between;font-size:.7em;color:#8d8f88}
.rf-dial{position:relative;display:grid;place-items:center}.rf-dial svg{width:100%;display:block}.rf-dial circle{fill:none;stroke-width:12}.rf-track{stroke:#eef0ea}.rf-arc{stroke:var(--accent);stroke-linecap:round}.rf-dial b{position:absolute;top:30%;font-size:2.6em;line-height:1}.rf-dial span{position:absolute;top:62%;font-size:.75em;color:#62635f}
@page{size:13.333in 7.5in;margin:0}
@media print{html{background:none;scroll-snap-type:none}.slide{width:13.333in;height:7.5in;aspect-ratio:auto;margin:0;font-size:15pt;break-after:page;-webkit-print-color-adjust:exact;print-color-adjust:exact}.slide:last-child{break-after:auto}}`;
