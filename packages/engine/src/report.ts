// The report as one HTML file with everything inside it: no scripts, no links to outside files. Matches ClimbOSKit's ReportHTML.
import { chatApp, model } from "./claude.ts";
import { compare, groupKinds, groupRows, isSmall, needsCaution, scorecard, stats, technical } from "./scoring.ts";
import { about, completed, hostOf, ids, text, title, viewport, type Act, type CheckArea, type Run, type Step, type Visit } from "./types.ts";

/** A team's own name and look on its reports, instead of climbOS's. */
export type Brand = { company: string; color: string; website: string; footer: string; /** The logo as a data: address. */ logo?: string };
export type ReportOptions = {
  previous?: Run | null; brand?: Brand | null;
  /** The PDF keeps each visit's steps as text, and opens nothing. */
  pdf?: boolean;
  /** A data: address for a screenshot, or "" without one. */
  picture?: (name: string, use: "finding" | "step", visit: Visit) => string;
  timeZone?: string;
};

export const escapeHtml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const e = escapeHtml;
const decimal = new Intl.NumberFormat("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1, roundingMode: "halfEven" } as Intl.NumberFormatOptions);
export const one = (v: number) => decimal.format(v);
/** Rounds halves away from zero, as Swift does. */
export const whole = (v: number) => String(Math.sign(v) * Math.round(Math.abs(v)) || 0);
const s = (n: number) => (n === 1 ? "" : "s");
const list = new Intl.ListFormat("en-US", { type: "conjunction" });

export function describe(a: Act): string {
  const t = a.target ? ` “${a.target}”` : "";
  switch (a.action) {
    case "click": return `Clicked${t}`;
    case "hover": return `Pointed at${t}`;
    case "type": return `Typed “${a.text}”${a.target ? ` in${t}` : ""}`;
    case "choose": return `Chose “${a.text}”`;
    case "scroll_down": return "Scrolled down";
    case "scroll_up": return "Scrolled up";
    case "back": return "Went back";
    case "tab": return a.count > 1 ? `Pressed Tab ${a.count} times` : "Pressed Tab";
    case "enter": return "Pressed Return";
    case "escape": return "Pressed Escape";
    case "wait": return "Waited";
    case "leave": return "Left the site";
  }
}

export const resultWord = { pass: "Pass", warning: "Could be better", fail: "Problem", notChecked: "Not checked" } as const;
export const facts = (run: Run) => {
  const t = stats(run), n = t.visitors;
  return [
    [`${run.analysis?.understood.length ?? 0} of ${n}`, "understood what the site is for"], [`${t.friction} of ${n}`, "left because something was hard"],
    [`${t.reachedFinal} of ${n}`, "pressed a final button, such as Sign up"], [`${t.deadClicks} of ${t.clicks}`, "clicks seemed to do nothing"],
    [one(t.averagePages), "pages seen on average"], [one(t.averageSteps), "actions taken on average"],
  ] as [string, string][];
};

export function reportHtml(run: Run, o: ReportOptions = {}): string {
  const { brand } = o, a = run.analysis, card = scorecard(run), t = stats(run), done = completed(run), maker = brand?.company ?? "climbOS";
  const visit = (id: string) => run.visits.find((v) => v.id === id), name = run.site?.name ?? hostOf(run.setup.url);
  const day = (iso: string, time: boolean) => new Intl.DateTimeFormat("en-US", { dateStyle: "long", ...(time ? { timeStyle: "short" as const } : {}), timeZone: o.timeZone ?? "UTC" }).format(new Date(iso));
  let b = "";
  const section = (heading: string, body: string) => { if (body) b += `<section><h2>${e(heading)}</h2>${body}</section>`; };
  const names = (who: string[]) => {
    const n = who.flatMap((id) => visit(id)?.persona.name ?? []);
    return n.length <= 4 ? n.join(", ") : `${n.slice(0, 3).join(", ")} and ${n.length - 3} more`;
  };
  const picture = (step: Step, v: Visit, use: "finding" | "step") => {
    const src = o.picture?.(step.screenshot, use, v);
    if (!src) return "";
    const size = viewport(v.device), dot = step.point ? `<i class=dot style="left:${one((step.point[0] / size.width) * 100)}%;top:${one((step.point[1] / size.height) * 100)}%"></i>` : "";
    return `<span class="shot ${v.device}"><img alt="${e(`What ${v.persona.name} saw at step ${step.index + 1}`)}" src="${e(src)}">${dot}</span>`;
  };

  if (brand) b += `<div class=brand>${brand.logo ? `<img alt="${e(brand.company)}" src="${e(brand.logo)}">` : `<b>${e(brand.company)}</b>`}</div>`;
  b += `<header><div><h1>${e(name)}</h1><p class=muted>${e(run.setup.url)}<br>${day(run.date, true)} · ${done.length} simulated visitor${s(done.length)} · ${e(title("mode", run.setup.mode))}</p></div>`;
  if (card) b += `<div class="grade g${card.letter}"><b>${card.letter}</b><span>${whole(card.overall)} of 100</span></div>`;
  b += "</header>";
  if (run.setup.mode === "task") b += `<p><b>Task:</b> ${e(run.setup.task)}</p>`;
  if (a) b += `<p class=lead>${e(a.headline)}</p><p>${e(a.summary)}</p>`;
  b += `<p class=note>The visitors are simulations played by ${brand ? "an AI model" : "Claude"}. They are good at finding problems and poor at predicting how many real people will sign up or buy. Check important decisions with real people.</p>`;

  if (card) section("Grades", `<table class=scores>${card.scores.map((x) => `<tr><th>${e(x.title)}</th><td class=letter>${x.letter}</td><td class=bar><i style="width:${whole(x.value)}%"></i></td><td class=num>${whole(x.value)}</td><td class=muted>${e(x.basis)}</td></tr>`).join("")}</table>`);
  if (a && t.visitors) {
    section("What happened", `<div class=facts>${facts(run).map(([v, label]) => `<div><b>${v}</b><span>${e(label)}</span></div>`).join("")}</div><h3>Why they left</h3><p>${t.leaveReasons.map((r) => `${e(title("leave", r.reason))}: ${r.count}`).join(" · ")}</p>`);
  }
  if (a) {
    section("Findings", a.findings.length ? a.findings.map((f) => {
      let h = `<article><h3><span class="sev ${f.severity}">${title("severity", f.severity)}</span> ${e(f.title)}</h3>`;
      h += `<p class=muted>${e(title("finding", f.area))} · ${f.visitors.length} of ${done.length} visitor${s(done.length)}: ${e(names(f.visitors))} · ${f.effort[0]!.toUpperCase()}${f.effort.slice(1)} fix</p>`;
      h += `<p>${e(f.detail)}</p><p><b>Fix:</b> ${e(f.recommendation)}</p>`;
      f.evidence.forEach((ev, i) => {
        const v = visit(ev.visitor), step = v?.steps[ev.step];
        if (v && step) h += `<figure>${i === 0 ? picture(step, v, "finding") : ""}<figcaption>“${e(step.act.comment)}” <span class=muted>${e(v.persona.name)}, ${v.persona.age}, step ${step.index + 1}</span></figcaption></figure>`;
      });
      return `${h}</article>`;
    }).join("") : "<p>No problems stood out.</p>");
    section("What works", a.strengths.length ? `<ul>${a.strengths.map((x) => `<li><b>${e(x.title)}.</b> ${e(x.detail)}</li>`).join("")}</ul>` : "");
    section("What visitors found", a.features.length ? `<table><tr><th>On the site</th><th>Found by</th></tr>${a.features.map((f) => `<tr><td>${e(f.name)}${f.primary ? " <span class=muted>(main)</span>" : ""}</td><td>${f.visitors.length} of ${done.length}</td></tr>`).join("")}</table>` : "");
  }
  const c = o.previous ? compare(run, o.previous) : null;
  if (c) {
    let h = `<p>Compared with ${day(c.previousDate, false)}.</p>`;
    if (c.differences.length) h += `<p class=note>Not like for like: this test had ${e(list.format(c.differences))}.</p>`;
    h += `<table><tr><th>Score</th><th>Before</th><th>Now</th><th>Change</th></tr>${c.changes.map((x) => { const d = whole(x.after - x.before); return `<tr><td>${e(x.title)}</td><td>${whole(x.before)}</td><td>${whole(x.after)}</td><td>${Number(d) > 0 ? "+" : ""}${d}</td></tr>`; }).join("")}</table>`;
    if (c.gone.length) h += `<p><b>Not seen this time:</b> ${e(c.gone.join("; "))}</p>`;
    if (c.still.length) h += `<p><b>Still there:</b> ${e(c.still.join("; "))}</p>`;
    section("Since the last test", h);
  }
  if (a) {
    let h = a.groupNotes.length ? `<ul>${a.groupNotes.map((n) => `<li>${e(n)}</li>`).join("")}</ul>` : "";
    for (const kind of groupKinds) {
      const rows = kind === "job" ? [] : groupRows(kind, run);
      if (rows.length < 2) continue;
      h += `<h3>${e(title("group", kind))}</h3>`;
      if (needsCaution(kind)) h += "<p class=muted>Read with care. Differences here can come from the AI’s assumptions about people.</p>";
      h += `<table><tr><th></th><th>Visitors</th><th>Understood</th><th>Left over a problem</th><th>Clarity</th><th>Ease</th><th>Trust</th></tr>${rows.map((r) => `<tr${isSmall(r) ? " class=small" : ""}><td>${e(r.name)}</td><td>${r.count}</td><td>${r.understood}</td><td>${r.friction}</td><td>${one(r.clarity)}</td><td>${one(r.ease)}</td><td>${one(r.trust)}</td></tr>`).join("")}</table>`;
    }
    section("By age and other groups", h && `<p class=muted>Ratings are out of 5. Groups of one or two visitors are gray: they describe those individuals, not a group.</p>${h}`);
  }
  section("Visitors", done.map((v) => {
    const p = v.persona, i = v.interview!;
    let h = `<article class=visit><h3>${e(p.name)} <span class=muted>${e(about(p))} · ${title("device", v.device)}${p.need === "none" ? "" : ` · ${e(title("need", p.need))}`}</span></h3>`;
    if (v.situation) h += `<p class=muted>${e(v.situation)}</p>`;
    h += `<p>“${e(i.purpose)}”</p><p class=muted>Clarity ${i.clarity} · Ease ${i.ease} · Trust ${i.trust} · Would return ${i.would_return} · ${title("intent", i.intent)} · Left: ${e(title("leave", v.leaveReason))}</p>`;
    h += `<p><b>Best:</b> ${e(i.best)} <b>Worst:</b> ${e(i.worst)} <b>Would change:</b> ${e(i.one_change)}</p>`;
    const steps = v.steps.map((x) => `<li>${o.pdf ? "" : picture(x, v, "step")}<div><b>${e(describe(x.act))}</b> “${e(x.act.comment)}”${x.nothingHappened ? " <span class=muted>Nothing happened.</span>" : ""}${x.stoppedAt != null ? ` <span class=muted>${e(maker)} stopped “${e(x.stoppedAt)}” before it was sent.</span>` : ""}</div></li>`).join("");
    return `${h}${o.pdf ? `<ol class=steps>${steps}</ol>` : `<details><summary>${v.steps.length} steps</summary><ol class=steps>${steps}</ol></details>`}</article>`;
  }).join(""));
  if (run.audit) {
    const score = technical(run.audit);
    let h = `<p>Measured by ${e(maker)} on ${run.audit.pages.length} pages, separately from the visitors.${score === null ? "" : ` Technical score: <b>${whole(score)} of 100</b>.`}</p>`;
    for (const area of ids<CheckArea>("check")) {
      const checks = run.audit.checks.filter((x) => x.area === area);
      if (checks.length) h += `<h3>${e(title("check", area))}</h3><table>${checks.map((x) => `<tr><td class="res ${x.result}">${resultWord[x.result]}</td><td><b>${e(x.title)}</b><br>${e(x.detail)}${x.examples.length ? `<ul class=examples>${x.examples.map((y) => `<li>${e(y)}</li>`).join("")}</ul>` : ""}</td></tr>`).join("")}</table>`;
    }
    section("Technical checks", h);
  }
  if (a?.checkWithPeople.length) section("Ask real people", `<ul>${a.checkWithPeople.map((q) => `<li>${e(q)}</li>`).join("")}</ul>`);
  section("How this was made", `<p>${method(run, brand).map(e).join(" ")}</p>`);
  if (brand) b += `<footer>${[brand.footer || brand.company, brand.website].filter(Boolean).map(e).join(" · ")}</footer>`;
  else b += `<footer>Made with climbOS · © ${new Date(run.date).getUTCFullYear()} Space Cherries LLC. All rights reserved.</footer>`;

  const color = brand && /^#[0-9a-fA-F]{6}$/.test(brand.color) ? `:root{--accent:${brand.color};--bar:${brand.color}}` : "";
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><title>${e(`${maker} report: ${name}`)}</title><style>${text.css}${color}</style></head><body><main>${b}</main></body></html>`;
}

/** How the test was done, in sentences. A branded report names neither climbOS nor Claude. */
export function method(run: Run, brand?: Brand | null): string[] {
  const maker = brand?.company ?? "climbOS";
  return [
    `${completed(run).length} of ${run.visits.length} visitors finished.`,
    brand ? "AI models played the visitors and wrote the analysis." : `Visitors were played by ${model(run.setup.visitorModel).title}; the analysis was written by ${model(run.setup.reportModel).title}.`,
    `Pages ran in Safari’s engine. ${maker} stopped every final button, so nothing was bought, sent or signed up for.`,
    ...(run.setup.signedIn ? ["Visitors used the site signed in."] : []),
    `${maker} counted the numbers and worked out the grades. ${brand ? "AI" : (chatApp(run.setup.visitorModel) ?? "Claude")} judged what visitors understood and wrote the findings.`,
  ];
}
