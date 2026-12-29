// The report as one HTML file with everything inside it: no scripts, no links to outside files. The Mac app runs this same code.
import { chatApp } from "./claude.ts";
import { badge, changes, checks as squares, escapeHtml, figureCss, figures, hero, metHow, one, plural, portrait, questions, reportWords, seenNote, seenTag, share, slug, strengths, vars, whole, type FaceSource } from "./figures.ts";
import { unsure, whyHtml } from "./insight.ts";
import { panelCss, panelFigures } from "./panel.ts";
import { compare, gradeScale, groupKinds, groupOf, groupRows, isSmall, needsCaution, REGRADED, technical } from "./scoring.ts";
import { quickFigures } from "./quick.ts";
import { docPart } from "./docActs.ts";
import { moreCaveat, moreCss, morePart } from "./moreActs.ts";
import { inboxPart } from "./inbox.ts";
import { contents, contentsHtml, hillside, MARK, pageLook } from "./look.ts";
import { adPart, noticedAd } from "./ad.ts";
import { checkedWhat, howPlayed, socialPart } from "./social.ts";
import { battleHow, placeOf, UNMET, unmet } from "./battle-report.ts";
import { namesOf } from "./battle.ts";
import { kindOf } from "./kinds/index.ts";
import { answersAt, countedHow, countedIn, countedSides, countedVersus, namesFor, mainCount, withoutRivals } from "./counted.ts";
import { copyLeftOut, copyStep, withoutOldName } from "./saved.ts";
import { stopsSaid, stopsSince } from "./stops.ts";
import { byParts, endTitle, inParts, NOT_FOR_PARTS, partName, partsOf, stayingFigure, stepDid } from "./staying.ts";
import { about, addressOf, completed, ids, missedSound, headName, title, viewport, type CheckArea, type Run, type Step, type Visit, madeSince } from "./types.ts";

/** A team's own name and look on its reports, instead of climbOS's. */
export type Brand = { company: string; color: string; website: string; footer: string; /** The logo as a data: address. */ logo?: string };
/** The team's color, when it is one. */
export const brandCss = (brand?: Brand | null) => (brand && /^#[0-9a-fA-F]{6}$/.test(brand.color) ? `:root{--accent:light-dark(${brand.color},color-mix(in oklab,${brand.color} 55%,#fff));--wash:${brand.color};--land:${brand.color}}` : "");
export type ReportOptions = {
  previous?: Run | null; brand?: Brand | null;
  /** The panel's earlier test, when a panel played this one. */
  panel?: Run | null;
  /** The PDF keeps each visit's steps as text, and opens nothing. */
  pdf?: boolean;
  /** A data: address for a screenshot, or "" without one. */
  picture?: (name: string, use: "finding" | "step" | "map", visit?: Visit) => string;
  /** A visitor's picture, as a file or an address. Without it the report shows initials. */
  face?: FaceSource;
  timeZone?: string;
  /** The parts a shared report or export shows. All of them when missing. "How this was made" is always there. */
  parts?: readonly ReportPart[];
  /** The landing page of an ad-to-page test. The report says its visitors came from the ad, whatever parts it shows. */
  fromAd?: boolean;
};
/** Said on the report of a landing page that was tested after an ad. */
export const FROM_AD = "These visitors came from an ad. In a simulated test of an ad they clicked it, and this is the page it opened. So they are only the people that ad brought, not this website’s usual visitors.";
/** Parts of a report that can be left out of a shared link or an export. */
export const REPORT_PARTS = ["overview", "findings", "compare", "groups", "visitors", "technical", "questions"] as const;
export type ReportPart = (typeof REPORT_PARTS)[number];
/** The parts a report can be shared or exported with. A battle has no groups, no checks of its own and nothing to compare with. */
export const partsOffered = (battle: boolean): ReportPart[] => REPORT_PARTS.filter((p) => !battle || !["compare", "groups", "technical"].includes(p));
/** A part's title, with the people named in the kind's words: "Readers and their steps" for an email. */
export const partTitle = (p: ReportPart, People = "Visitors") => (p === "visitors" ? `${People} and their steps` : partTitles[p]);
export const partTitles: Record<ReportPart, string> = { overview: "Overview and charts", findings: "Findings and what works", compare: "Since the last test", groups: "Groups", visitors: "Visitors and their steps", technical: "Technical checks", questions: "Questions and unsure findings" };
/** Keeps only known parts, in their usual order. Empty or missing means every part. */
export const cleanParts = (asked: readonly string[] | null | undefined): ReportPart[] | undefined => {
  const kept = REPORT_PARTS.filter((p) => asked?.includes(p));
  return kept.length && kept.length < REPORT_PARTS.length ? kept : undefined;
};
const e = escapeHtml;
const list = new Intl.ListFormat("en-US", { type: "conjunction" });
export const resultWord = { pass: "Pass", warning: "Could be better", fail: "Problem", notChecked: "Not checked" } as const;

export function reportHtml(run: Run, o: ReportOptions = {}): string {
  const r = reportPage(run, o);
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><title>${e(r.title)}</title><style>${r.css}</style></head><body class=rp>${r.bar}${r.page}</body></html>`;
}
/** A report in pieces, for a page that has a bar and a foot of its own. */
export function reportPage(named: Run, o: ReportOptions = {}) {
  // A report as a page or a file can go anywhere, so it names no other business somebody put on the shelf.
  const run = withoutOldName(withoutRivals(named)), counted = countedIn(run);
  const { brand } = o, shows = (p: ReportPart) => !o.parts || o.parts.includes(p), a = run.analysis, done = completed(run), maker = brand?.company ?? "climbOS", still = Boolean(o.pdf), w = reportWords(run);
  const visit = (id: string) => run.visits.find((v) => v.id === id), name = headName(run);
  const day = (iso: string, time: boolean) => new Intl.DateTimeFormat("en-US", { dateStyle: "long", ...(time ? { timeStyle: "short" as const } : {}), timeZone: o.timeZone ?? "UTC" }).format(new Date(iso));
  let b = "";
  const section = (heading: string, body: string, note = "") => {
    if (!body) return;
    b += `<section id="${slug(heading)}" class="rf-block part"><h2>${e(heading)}</h2>${note && `<p class=rf-note>${e(note)}</p>`}${body}</section>`;
  };
  const names = (who: string[]) => {
    const n = who.flatMap((id) => visit(id)?.persona.name ?? []);
    return n.length <= 4 ? n.join(", ") : `${n.slice(0, 3).join(", ")} and ${n.length - 3} more`;
  };
  const picture = (step: Step, v: Visit, use: "finding" | "step") => {
    // What was read has no picture, nor has a competitor's page where competitors have no names.
    if (!step.screenshot) return "";
    const src = o.picture?.(step.screenshot, use, v);
    if (!src) return "";
    if (step.part !== undefined) return `<span class="shot desktop"><img loading=lazy alt="${e(step.part ? `From “${partName(step)}”` : "The first look, among others")}" src="${e(src)}"></span>`;
    const size = viewport(v.device), dot = step.point ? `<i class=dot style="left:${one((step.point[0] / size.width) * 100)}%;top:${one((step.point[1] / size.height) * 100)}%"></i>` : "";
    return `<span class="shot ${v.device}"><img loading=lazy alt="${e(`What ${v.persona.name} saw at step ${step.index + 1}`)}" src="${e(src)}">${dot}</span>`;
  };

  const quick = run.setup.quick === true && a !== undefined;
  // An email test opens with what its readers did in the inbox, quick check or not.
  const inbox = shows("overview") ? inboxPart(run) : null;
  if (inbox) section("In the inbox", inbox.body, inbox.note);
  const ad = shows("overview") ? adPart(run) : null;
  if (ad) section("On the results page", ad.body, ad.note);
  const social = shows("overview") ? socialPart(run, o.face) : null;
  if (social) section(social.heading, social.body, social.note);
  const doc = shows("overview") ? docPart(run, o.face) : null;
  if (doc) section(doc.heading, doc.body, doc.note);
  const more = shows("overview") ? morePart(run, o.face, brand ? "an AI assistant" : undefined, still) : null;
  if (more) section(more.heading, `<div class=rf-acts>${more.body}</div>`, more.note);
  if (a && !quick && shows("findings")) {
    section("Findings", a.findings.length ? a.findings.map((f, i) => {
      const quotes = f.evidence.flatMap((ev) => { const v = visit(ev.visitor), step = v?.steps[ev.step]; return v && step ? [{ v, step, words: ev.words }] : []; }), shot = quotes[0] ? picture(quotes[0].step, quotes[0].v, "finding") : "";
      return `<article id="${e(f.id)}" class="finding${shot ? ` with ${quotes[0]!.v.device}` : ""}"><div><h3>${badge(f, i)}<span>${e(f.title)}</span></h3><p class=muted>${title("severity", f.severity)} · ${seenTag(run, f) && `${seenTag(run, f)} · `}${e(title("finding", f.area))} · ${f.effort[0]!.toUpperCase()}${f.effort.slice(1)} fix · ${f.visitors.length} of ${plural(done.length, w.one)}: ${e(names(f.visitors))}</p>${w.parts && partsOf(run, f).length ? `<p class=muted>In ${e(inParts(partsOf(run, f)))}</p>` : ""}<p>${e(f.detail)}</p>${whyHtml(run, f)}<p class=fix><b>Fix</b> ${e(f.recommendation)}</p>${quotes.filter((q) => q.words || q.step.act.comment.trim() || inTheWay(run, q.step)).map((q) => `<blockquote>${q.words || q.step.act.comment.trim() ? `“${e(q.words || q.step.act.comment)}”` : ""} <span class=muted>${portrait(q.v.persona, o.face, "rf-small-face")}${e(q.v.persona.name)}, ${q.v.persona.age}, ${q.step.part ? `at “${e(partName(q.step))}”` : `step ${q.step.index + 1}`}</span>${q.words ? "" : inTheWay(run, q.step)}</blockquote>`).join("")}${f.evidence.flatMap((x) => (x.quote ? [`<p class=muted>In the ${e(w.thing)}: “${e(x.quote)}”</p>`] : x.on ? [`<p class=muted>What was on: ${e(x.on)}</p>`] : [])).join("")}</div>${shot}</article>`;
    }).join("") : `<p>${unmet(run) ? UNMET : "No problems stood out."}</p>`, seenNote(run) ?? "");
    b += strengths(run);
  }
  const battle = run.setup.battle, called = battle && namesOf(battle.sites), c = o.previous && !battle ? compare(run, o.previous) : null;
  if (c && !quick && shows("compare")) section("Since the last test", `${c.differences.length ? `<p class=caution>Not like for like: this test had ${e(list.format(c.differences))}.</p>` : ""}${c.regraded ? `<p class=muted>${REGRADED}</p>` : ""}${changes(run, o.previous!)}${c.gone.length ? `<p><b>Not seen this time:</b> ${e(c.gone.join("; "))}</p>` : ""}${c.still.length ? `<p><b>Still there:</b> ${e(c.still.join("; "))}</p>` : ""}${stopsSince(run, o.previous!)}`, `Compared with ${day(c.previousDate, false)}.`);
  if (counted && o.previous && !quick && shows("compare") && countedSides([o.previous, run])) b += countedVersus([o.previous, run], ["Before", "Now"], () => -1, "Since the last test");
  if (a && !quick && !battle && shows("groups")) {
    let h = a.groupNotes.length ? `<ul class=dots>${a.groupNotes.map((n) => `<li>${e(n)}</li>`).join("")}</ul>` : "";
    const notes = h; h = "";
    const main = mainCount(run);
    for (const kind of groupKinds) {
      const rows = kind === "job" || (w.parts && NOT_FOR_PARTS.includes(kind)) ? [] : groupRows(kind, run);
      if (rows.length < 2) continue;
      h += `<div><h3>${e(title("group", kind))}</h3>${needsCaution(kind) ? "<p class=muted>Read with care. Differences here can come from the AI’s assumptions about people.</p>" : ""}`;
      h += `<div class=wide><table><tr><th></th>${counted === "shelf" ? "" : `<th>${w.hides ? `Could say what it ${w.it === "ad" ? "offers" : "was for"}` : counted ? w.got[0]!.toUpperCase() + w.got.slice(1) : w.parts ? "Could say what it is about" : "Understood"}</th>`}<th>${main ? main.title : w.parts ? "Put off by something" : "Left over a problem"}</th>${(namesFor(run)?.short ?? ["Clarity", "Ease", "Trust"]).map((x) => `<th>${x}</th>`).join("")}</tr>${rows.map((r) => `<tr${isSmall(r) ? " class=small" : ""}><th>${e(r.name)}</th>${counted === "shelf" ? "" : `<td>${share(r.understood, r.noticed ?? r.count, "good")}</td>`}<td>${main ? share(done.filter((v) => main.who.includes(v.id) && groupOf(kind, v) === r.name).length, r.count, "good") : share(r.friction, r.count, "bad")}</td>${[r.clarity, r.ease, r.trust].map((x) => `<td>${r.noticed === 0 ? "–" : one(x)}</td>`).join("")}</tr>`).join("")}</table></div></div>`;
    }
    section("By age and other groups", h || notes ? `${notes}${h && `<div class=rp-groups>${h}</div>`}` : "", `Ratings are out of 5${w.hides ? ` and come only from ${w.many} who noticed the ${w.it}` : ""}. Groups ${w.hides ? "where fewer than 3 noticed it" : `of one or two ${w.many}`} are gray: they describe those individuals, not a group.`);
  }
  if (!quick && shows("visitors") && done.length) section(w.People, `<div class=rp-visits>${done.map((v) => {
    const p = v.persona, i = v.interview!;
    let h = `<article class=visit><h3 class=who>${portrait(p, o.face, "rf-big-face")}<span>${e(p.name)} <span class=muted>${e(about(p))}${w.parts ? "" : ` · ${title("device", v.device)}`}${p.need === "none" ? "" : ` · ${e(title("need", p.need))}`}${missedSound(v) ? " · Sound off" : ""}</span></span></h3>${v.situation ? `<p class=muted>${e(v.situation)}</p>` : ""}`;
    if (called) h += `<p>“${e(v.chose?.why ?? i.best)}”</p><dl class=marks><div><dt>Chose</dt><dd>${e(v.chose?.site ? called.get(v.chose.site) ?? "" : "Nothing")}</dd></div>${v.chose?.almost ? `<div><dt>Came close</dt><dd>${e(called.get(v.chose.almost) ?? "")}</dd></div>` : ""}<div><dt>Would go ahead</dt><dd>${e(title("intent", i.intent))}</dd></div></dl>`;
    else h += `<p>“${e(i.purpose)}”</p><dl class=marks>${(w.hides && !noticedAd(v, run) ? [[`Noticed the ${w.it}`, "No"], ["Left", endTitle(run, v)]] as const : [[namesFor(run)?.clarity ?? "Clarity", `${i.clarity} of 5`], [namesFor(run)?.ease ?? "Ease", `${i.ease} of 5`], [namesFor(run)?.trust ?? "Trust", `${i.trust} of 5`], [w.hides || w.parts || namesFor(run) ? w.again : "Would return", `${i.would_return} of 5`], [w.parts ? "Would act on it" : "Would act", title("intent", i.intent)], [w.parts ? "Ended" : "Left", endTitle(run, v)]] as const).filter(([k]) => !counted || !["Ended", "Would act on it"].includes(k)).map(([k, x]) => `<div><dt>${k}</dt><dd>${e(x)}</dd></div>`).join("")}</dl>`;
    h += `<p><b>Best:</b> ${e(i.best)} <b>Worst:</b> ${e(i.worst)} <b>Would change:</b> ${e(i.one_change)}</p>${stopsSaid(v).length ? `<p>${stopsSaid(v).map(([k, x]) => `<b>${k}${k.endsWith("?") ? "" : ":"}</b> ${e(x)}`).join(" ")}</p>` : ""}`;
    const steps = v.steps.map((x, n) => `<li id="${v.id}-${n + 1}">${still ? "" : picture(x, v, "step")}<div><b>${e(x.part ? `${partName(x)}${x.act.action === "leave" ? `. ${w.left}` : ""}` : `${battle ? `${placeOf(run, x)}: ` : ""}${stepDid(v, x, w.left)}`)}</b>${x.act.comment.trim() ? ` “${e(x.act.comment)}”` : ""}${x.act.own_words ? ` <span class=muted lang="und">${e(x.act.own_words)}</span>` : ""}${answersAt(run, x, "shared").map((y) => ` <span class=muted>${e(`${y.label}: ${y.text}`.replace(/[.\s]+$/, ""))}.</span>`).join("")}${x.nothingHappened ? " <span class=muted>Nothing happened.</span>" : ""}${copyStep(x) ? ` <span class=muted>${copyStep(x)}</span>` : ""}${x.stoppedAt != null ? ` <span class=muted>${e(maker)} stopped “${e(x.stoppedAt)}” before it was sent.</span>` : ""}</div></li>`).join("");
    return `${h}${still ? `<ol class=steps>${steps}</ol>` : `<details><summary>${counted ? plural(v.steps.length, "question") : w.parts ? plural(v.steps.filter((x) => x.part).length, "part") : plural(v.steps.length, "step")}</summary><ol class=steps>${steps}</ol></details>`}</article>`;
  }).join("")}</div>`);
  if (run.audit && !quick && !battle && shows("technical") && !(w.parts && !run.audit.checks.length)) {
    const score = technical(run.audit), checked = checkedWhat(run), worst = { fail: 0, warning: 1, notChecked: 2, pass: 3 };
    // Some checks name climbOS, which a branded report never does. A website's are left as they always were.
    const own = (t: string) => (w.site ? t : t.replaceAll("climbOS", () => maker));
    const rows = ids<CheckArea>("check").map((area) => {
      const all = run.audit!.checks.filter((x) => x.area === area).sort((x, y) => worst[x.result] - worst[y.result]);
      return all.length ? `<h3>${e(title("check", area))}</h3><table>${all.map((x) => `<tr><td class="res ${x.result}">${resultWord[x.result]}</td><td><b>${e(x.title)}</b>${x.weight ? "" : " <span class=muted>· Not graded</span>"}<br>${e(own(x.detail))}${x.examples.length ? `<ul class=examples>${x.examples.map((y) => `<li>${e(y)}</li>`).join("")}</ul>` : ""}</td></tr>`).join("")}</table>` : "";
    }).join("");
    section(w.parts ? "Checks" : "Technical checks", `${squares(run)}${still ? rows : `<details><summary>Every check in words</summary>${rows}</details>`}`, `${checked ? `Checked by ${maker}: ${checked}` : w.serp ? `Checked by ${maker}: the ad’s words, the rules for ads and the landing page` : w.parts ? `Counted by ${maker} in the ${w.thing} itself` : `Measured by ${maker} on ${plural(run.audit.pages.length, "page")}`}, separately from the ${w.many}.${score === null ? "" : ` Technical score: ${whole(score)} of 100.`}`);
  }
  if (!quick && shows("questions")) b += questions(run) + unsure(run);
  section("How this was made", `<p>${method(run, brand).map(e).join(" ")}</p>`);

  const logo = brand ? (brand.logo ? `<img alt="${e(brand.company)}" src="${e(brand.logo)}">` : `<b>${e(brand.company)}</b>`) : "";
  const top = `${brand && still ? `<div class=brand>${logo}</div>` : ""}${hero(run, `<b>${e(name)}</b>${addressOf(run) ? ` · ${e(addressOf(run))}` : ""}<br>${day(run.date, true)} · ${plural(done.length, w.simulated)} · ${e(metHow(run))}${!brand && chatApp(run.setup.visitorModel) ? ` · Made with ${e(chatApp(run.setup.visitorModel)!)}` : ""}`, `The ${w.People.toLowerCase()} are simulations played by ${brand ? "an AI model" : chatApp(run.setup.visitorModel) ?? "Claude"}. ${(more && moreCaveat(run)) ?? w.caveat ?? "They are good at finding problems and poor at predicting how many real people will sign up or buy."} Check important decisions with real people.`, still || w.parts || battle ? "" : hillside(run, o.face))}${o.fromAd ? `<p class=caution>${e(FROM_AD)}</p>` : ""}`;
  const changed = o.panel && shows("overview") ? panelFigures(o.panel, run, o.face) : "";
  const foot = brand ? [brand.footer || brand.company, brand.website].filter(Boolean).map(e).join(" · ") : `Made with climbOS · © ${new Date(run.date).getUTCFullYear()} Space Cherries LLC. All rights reserved.`;
  const color = brandCss(brand);
  const main = `${top}${!shows("overview") ? "" : quick ? `${stayingFigure(run, o.face, still, false, (name) => o.picture?.(name, "map") || undefined)}${quickFigures(run, o.face)}` : figures(run, still, o.face, (name) => o.picture?.(name, "map") || undefined, "shared")}${changed}${b}`;
  const nav = still ? "" : contentsHtml(contents(main, { Findings: a?.findings.length ?? 0, [w.People]: done.length }));
  const css = `${vars}${figureCss}${pageCss}${still ? "" : pageLook}${changed && panelCss}${more ? moreCss : ""}${color}`;
  const page = still ? `<main class=rf>${main}<footer>${foot}</footer></main>` : `<div class="rp-page rf-has-toc"><div class=rp-side>${nav}</div><main class=rf>${main}<footer>${foot}</footer></main></div>`;
  return { css, page, title: `${maker} report: ${name}`, bar: still ? "" : `<div class=rp-bar>${logo || `${MARK}<b>climbOS</b>`}<span>${e(name)}, ${day(run.date, false)}</span></div>` };
}

/** What a step says got in the person's way, beside what they muttered, which can be about something else. Reports before engine 4 read as they did. */
const inTheWay = (run: Run, step: Step) => (madeSince(run, 4) && step.act.issue.trim() ? `<br><span class=muted>In the way: ${e(step.act.issue.trim())}</span>` : "");
/** What this kind of test can't see, so nobody takes silence for a pass. Nothing for a kind whose own notes say it. */
const unseen = (run: Run, w: { People: string }) => !madeSince(run, 4) ? [] : kindOf(run.setup).type === "website"
  ? [`What it couldn’t see: everyone visited from one place, usually a server in the United States, so prices, languages and delivery can differ elsewhere. ${madeSince(run, 8) ? `About half of the ${w.People.toLowerCase()} had their sound on. They were told when a page played sound, but couldn’t hear it. Nobody could swipe or pinch` : madeSince(run, 7) ? `${w.People} were told when a page played sound, but couldn’t hear it. Nobody could swipe or pinch` : "The sound was off, nobody could swipe or pinch"}, and nobody saw what comes after the last button.`]
  : kindOf(run.setup).inbox ? [`What it couldn’t see: ${w.People.toLowerCase()} met it in one made-up inbox. Other mail apps can show it differently, and whether it lands in the spam folder wasn’t tested.`] : [];

/** How the test was done, in sentences. A branded report names neither climbOS nor Claude, and none names a model. */
export function method(run: Run, brand?: Brand | null): string[] {
  const maker = brand?.company ?? "climbOS", app = chatApp(run.setup.visitorModel) ?? "Claude", w = reportWords(run), inbox = Boolean(kindOf(run.setup).inbox);
  return [
    `${completed(run).length} of ${run.visits.length} ${w.many} finished.`,
    brand ? `AI models played the ${w.many} and wrote the analysis.` : `${app} played the ${w.many}, and ${chatApp(run.setup.reportModel) ?? "Claude"} wrote the analysis.`,
    inbox ? `The inbox ran in Safari’s engine. ${maker} stopped every Send button, so no email was sent.` : run.setup.battle ? battleHow(maker) : countedIn(run) ? countedHow(run, maker) : w.parts ? `The ${w.thing} was given to ${w.many} in ${run.work ? plural(run.work.parts.length, "part") : "parts"}, one after another, and nobody knew what came later.${run.work?.unit === "seconds" ? " What is heard was written down for them, and what is seen was shown as still pictures." : ""}` : w.serp ? "The results page ran in Safari’s engine, with other ads and results that are made up. No real search was made and no real ad was clicked." : howPlayed(run, maker) ?? `Pages ran in Safari’s engine. ${maker} stopped every final button, so nothing was bought, sent or signed up for.`,
    ...unseen(run, w),
    "Their pictures are portraits made by AI, not photos of real people.",
    ...(run.setup.ownLanguage ? [`${w.People} thought in their own languages. Their words are shown in English, with the original beside each step.`] : []),
    ...(run.setup.quick ? [`This was a quick check. Three ${w.many} find the obvious problems and miss others.`] : []),
    ...(copyLeftOut(run) ? [copyLeftOut(run)!.replace("The report left out", `${maker} left out`)] : []),
    ...(run.setup.signedIn ? [w.site ? "Visitors used the site signed in." : `${w.People} were signed in.`] : []),
    run.setup.battle ? `${maker} counted the choices. ${brand ? "AI" : app} grouped the reasons and wrote the findings.` : `${maker} counted the numbers${countedIn(run) ? "" : " and worked out the grades"}. ${brand ? "AI" : app} judged what ${w.many} understood and wrote the findings.`,
    ...(gradeScale(run) >= 2 && !countedIn(run) && !run.setup.battle ? ["A rating of 3 of 5 counts as a C, 4 as a B and 5 as an A."] : []),
  ];
}

export const pageCss = `html{scroll-behavior:smooth;-webkit-text-size-adjust:100%}body.rp{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}}
:where(.rp){box-sizing:border-box;*{box-sizing:border-box}main{max-width:1048px;margin:0 auto;padding:36px 24px 60px}.rp-page>main{margin:0;padding:0;max-width:none}
.part{padding-top:0}.part h3{font-size:15px;line-height:1.35;font-weight:650;margin:24px 0 6px}.part p+p{margin-top:8px}.part>p,.part article p{max-width:72ch}.muted,footer{color:var(--muted);font-weight:400}
.caution,.fix{background:var(--tint);border-radius:8px}.rf .caution{padding:10px 14px;margin:14px 0}.rf .fix{padding:12px 14px;margin-top:14px;max-width:none}.fix b{margin-right:6px}
.finding,.visit{border:1px solid var(--line);border-radius:12px;padding:22px 24px;background:var(--bg);scroll-margin-top:84px}.finding{margin-top:14px}.part h2+.finding,.part .rf-note+.finding{margin-top:18px}.finding h3{display:flex;gap:11px;align-items:flex-start;margin:0 0 6px;font-size:18px;letter-spacing:-.01em}.finding.with{display:grid;grid-template-columns:minmax(0,1fr) 300px;gap:32px;align-items:start}.finding.phone{grid-template-columns:minmax(0,1fr) 170px}.finding:target{outline:2px solid var(--accent);outline-offset:3px}
blockquote{margin:14px 0 0;padding:0}blockquote+blockquote{padding-top:14px;border-top:1px solid var(--line)}
.shot{position:relative;display:inline-block;line-height:0;border:1px solid var(--line);border-radius:8px;overflow:hidden}.shot img{max-width:100%;height:auto;max-height:560px}.dot{position:absolute;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;border:3px solid #e0302a;box-shadow:0 0 0 2px #fff}
table{border-collapse:collapse;width:100%;margin:4px 0 12px}th,td{text-align:left;padding:8px 14px 8px 0;border-bottom:1px solid var(--line);vertical-align:top;overflow-wrap:anywhere}th{font-weight:600}tr:first-child>th{color:var(--muted);font-weight:500;font-size:12px;vertical-align:bottom}
.rp-groups{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;margin-top:18px}.rp-groups>div{border:1px solid var(--line);border-radius:12px;padding:18px 20px 8px;background:var(--bg);min-width:0}.rp-groups h3{margin:0 0 4px}.rp-groups .muted{font-size:12.5px}.wide{overflow-x:auto}.wide table{font-variant-numeric:tabular-nums;margin:0}.wide tr:last-child>*{border-bottom:0}.wide th,.wide td{padding-right:10px}.wide th:first-child{width:27%}.wide td:nth-child(n+4),.wide th:nth-child(n+4){width:12%;padding-right:0;text-align:right}.small th,.small td{color:var(--muted);font-weight:400}.small .rf-share>i{opacity:.55}.rf-share>i{max-width:100%}
.res{white-space:nowrap;width:130px;font-weight:600}.res.pass{color:var(--good)}.res.warning{color:var(--warn)}.res.fail{color:var(--bad)}.res.notChecked{color:var(--muted)}.rf .examples{margin:4px 0 0;padding-left:18px;color:var(--muted);font-size:12px;list-style:disc}.rf .dots{list-style:disc;padding-left:20px;max-width:72ch}
.rp-visits{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;align-items:start;margin-top:18px}.visit:has(details[open]){grid-column:1/-1}.part h3.who{display:flex;gap:14px;align-items:center;margin:0 0 12px;font-size:16px}.who .muted{display:block;font-size:13px}blockquote .muted{display:block;margin-top:6px}
.marks{display:flex;flex-wrap:wrap;gap:10px 24px;margin:14px 0!important;padding:12px 0!important;border-block:1px solid var(--line)}.marks dt{font-size:12px;color:var(--muted)}.marks dd{font-weight:600}
.rf .steps{padding-left:22px;list-style:decimal;margin-top:10px}.steps li{margin:0 0 14px;scroll-margin-top:84px}.steps li:target{background:var(--tint);outline:10px solid var(--tint);border-radius:2px}.steps li div{margin-top:6px}.steps .shot{max-width:420px}.steps .phone{max-width:200px}summary{cursor:pointer;color:var(--accent)}details{margin-top:12px}
footer{margin-top:64px;padding-top:16px;border-top:1px solid var(--line);font-size:12px}.brand{margin-bottom:22px;font-size:17px}.brand img{max-height:44px;max-width:220px;display:block}
@media(max-width:720px){.finding,.visit{padding:18px}.finding.with,.finding.phone{grid-template-columns:minmax(0,1fr)}.finding.phone .shot{max-width:220px}.rp-groups,.rp-visits{grid-template-columns:minmax(0,1fr)}}
@media print{main{max-width:none;padding:0}.part h3,.finding h3{font-size:12.5px}.part h3{break-after:avoid}.shot,tr,li,.rp-groups>div,.finding{break-inside:avoid}footer{margin-top:24px;break-before:avoid}.shot img{max-height:260px}.finding,.visit{padding:14px 16px}.finding.with{grid-template-columns:minmax(0,1fr) 230px;gap:18px}.finding.phone{grid-template-columns:minmax(0,1fr) 110px}.rp-visits{grid-template-columns:minmax(0,1fr)}}}
@media print{body.rp{font-size:11px;-webkit-print-color-adjust:exact;print-color-adjust:exact}}`;
