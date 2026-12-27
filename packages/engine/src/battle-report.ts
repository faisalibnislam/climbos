// The report of a battle: who was chosen, why it wasn't the team's own website, what the others did better, what to change first and how each buyer decided. Counted in battle.ts and drawn here,
// the same for the app, a shared page, the PDF and the slides. It has no grade, and none of the parts that ask whether one website was understood.
import { choicesIn, CLOSED_TITLE, namesOf, neverMet, NOTHING, results, siteOf, tooFew as stopped, type Row } from "./battle.ts";
import { badge, block, escapeHtml as e, pct, plural, portrait, type FaceSource } from "./figures.ts";
import { title, type Finding, type Run, type Step, type Visit } from "./types.ts";

/** Fewer choices than this show reasons and no shares. */
export const FEW_BUYERS = 5;
export const BATTLE_CAVEAT = "This shows why people choose. It can’t tell how many real customers would. Nobody could use a search box, so a shop people mostly search in is harder to judge here.";
const list = new Intl.ListFormat("en-US");
const ownOf = (run: Run) => run.setup.battle!.sites.find((s) => s.own)!.id;
const nameIn = (run: Run) => { const names = namesOf(run.setup.battle?.sites ?? []); return (id: string | null | undefined) => (id ? names.get(id) ?? id : "Nothing"); };
const dot = (t: string) => (/[.!?…]$/.test(t.trim()) ? t.trim() : `${t.trim()}.`);

// What it says, once for the page and the slides

/** What the buyers were after, in a line. */
export const wanted = ({ setup: { battle } }: Pick<Run, "setup">): string => (battle ? [dot(battle.goal), battle.budget?.trim() && `Budget: ${dot(battle.budget)}`, battle.deadline?.trim() && `Needed by: ${dot(battle.deadline)}`].filter(Boolean).join(" ") : "");
/** Where a step was: the website's name, or the list. Null for any other test. */
export const placeOf = (run: Pick<Run, "setup">, s: Pick<Step, "url" | "site">): string | null => { const { battle } = run.setup, id = battle && siteOf(s, run.setup); return !battle ? null : id ? namesOf(battle.sites).get(id) ?? id : "The list"; };
/** The same as a place somebody is at: “On Quillbeck”, “On the list”. Null for any other test. */
export const onPlace = (run: Pick<Run, "setup">, s: Pick<Step, "url" | "site">): string | null => { const at = placeOf(run, s); return at && `On ${siteOf(s, run.setup) ? at : "the list"}`; };
/** One stretch of a buyer's way: the website or the list, from which step, and how many steps they spent there. `busy` is one they pressed and couldn't get into. */
export type Stop = { site: string | null; first: number; steps: number; busy?: true };
export function wayOf(run: Pick<Run, "setup">, v: Pick<Visit, "steps">): Stop[] {
  const way: Stop[] = [];
  for (const [i, s] of v.steps.entries()) {
    const site = siteOf(s, run.setup), last = way.at(-1);
    if (last && last.site === site && !last.busy) last.steps++; else way.push({ site, first: i, steps: 1 });
    if (s.busy) way.push({ site: s.busy, first: i, steps: 0, busy: true });
  }
  return way;
}
type Said = { visitor: string; words: string };
/** A reason, a website's or for nothing, with whoever had it and what each of them said. */
export type Reasoned = { site: string | null; text: string; said: Said[] };
/** Why buyers didn't go with the team's own: the reasons for others and for nothing, what got in the way on it for people who opened it and left it, and how many never did. `won` is counted from the choices, never from the reasons. */
export function whyNotYou(run: Run): { won: boolean; others: Reasoned[]; against: { visitor: string; issue: string; words: string; step: number }[]; unopened: number; lost: number; of: number } {
  const own = ownOf(run), all = choicesIn(run), by = new Map(all.map((x) => [x.v.id, x])), told = run.analysis?.battle?.reasons ?? [], named = new Set(told.flatMap((r) => r.visitors));
  const others: Reasoned[] = [...told.map((r) => ({ site: r.site, text: r.text, said: r.visitors.flatMap((id) => { const x = by.get(id); return x ? [{ visitor: id, words: x.chose.why }] : []; }) })),
    // Whoever the writer left out stands in their own words.
    ...all.filter((x) => !named.has(x.v.id)).map((x) => ({ site: x.chose.site, text: "", said: [{ visitor: x.v.id, words: x.chose.why }] }))].filter((r) => r.site !== own && r.said.length).sort((a, b) => b.said.length - a.said.length);
  const lost = all.filter((x) => x.saw.has(own) && x.chose.site !== own);
  const against = lost.flatMap(({ v }) => { const s = v.steps.findLast((x) => siteOf(x, run.setup) === own && x.act.issue.trim()); return s ? [{ visitor: v.id, issue: s.act.issue.trim(), words: s.act.comment, step: s.index }] : []; });
  return { won: results(run).every((r) => r.site === own || !r.chosen), others, against, unopened: all.filter((x) => !x.saw.has(own)).length, lost: lost.length, of: all.length };
}
/** What each website did better. For the others, only from buyers who opened the team's own too: nobody else can compare them. */
export function betterAt(run: Run): { site: string; what: { text: string; visitors: string[] }[] }[] {
  const own = ownOf(run), all = choicesIn(run), saw = new Map(all.map((x) => [x.v.id, x.saw])), told = run.analysis?.battle?.better ?? all.flatMap((x) => (x.chose.better ?? []).map((b) => ({ site: b.site, text: b.what, visitors: [x.v.id] })));
  return results(run).flatMap(({ site }) => {
    const what = told.filter((b) => b.site === site).flatMap((b) => { const visitors = b.visitors.filter((id) => site === own || saw.get(id)?.has(own)); return visitors.length ? [{ text: b.text, visitors }] : []; }).sort((a, b) => b.visitors.length - a.visitors.length);
    return site !== NOTHING && what.length ? [{ site, what }] : [];
  }).sort((a, b) => Number(a.site === own) - Number(b.site === own));
}
export const UNMET = "Nobody opened your website, so there is nothing to go by. Why they went elsewhere says more.";
/** Whether nobody who chose had opened the team's own website. Then nothing can be said of it, good or bad. False for any other test. */
export const unmet = (run: Run): boolean => { if (!run.setup.battle) return false; const own = ownOf(run), all = choicesIn(run); return all.length > 0 && all.every((x) => !x.saw.has(own)); };
/** How many buyers who chose met a page of this website that it keeps closed to automated visits. */
const shutOut = (run: Run, site: string) => choicesIn(run).filter(({ v }) => v.steps.some((s) => s.pageTitle === CLOSED_TITLE && siteOf(s, run.setup) === site)).length;
const closedAfter = (n: number) => `closed after the first ${n === 1 ? "buyer" : `${n} buyers`}.`;
/** When a website of the table closed and why, or nothing. */
export const closedSaid = ({ closed }: Row) => (closed ? `It ${closedAfter(closed.after)} ${closed.why}` : "");
/** Why some buyers never set out: there was too little left to choose between. */
function endedEarly(run: Run): string {
  const { battle } = run.setup, out = run.audit?.notVisited ?? [], n = choicesIn(run).length;
  if (!battle || !stopped(battle, out) || n >= run.visits.length) return "";
  const own = ownOf(run);
  return `The battle ended after ${n} of ${plural(run.visits.length, "buyer")}, because ${out.some((x) => x.site === own) ? "your website couldn’t be visited any more" : `only ${nameIn(run)(own)} could still be visited`}.`;
}
const tooFew = (n: number) => (n < FEW_BUYERS ? `Only ${plural(n, "buyer")} chose, which is too few to read as shares. Read their reasons.` : "");

// The page

/** Quotes with who said them. The rest is one press away, and all of it is on paper. */
function quotes(run: Run, all: { visitor: string; words: string; step?: number }[], from: FaceSource | undefined, still: boolean, most: number): string {
  const row = ({ visitor, words, step }: (typeof all)[number]) => { const p = run.visits.find((v) => v.id === visitor)!.persona, name = `${e(p.name)}, ${p.age}`; return `<li>${portrait(p, from, "rf-small-face")}<div><p>“${e(words)}”</p><small>${still || step === undefined ? name : `<a href="#${visitor}-${step + 1}">${name}</a>`}</small></div></li>`; };
  const rest = all.slice(most), one = (part: typeof all) => `<ul class=rf-heard>${part.map(row).join("")}</ul>`;
  return still || !rest.length ? one(all) : `${one(all.slice(0, most))}<details class=rf-rest><summary>${rest.length} more</summary>${one(rest)}</details>`;
}
function table(run: Run, rows: Row[], n: number): string {
  const own = ownOf(run), call = nameIn(run), told = new Set(run.analysis?.battle?.reasons.map((r) => r.site ?? NOTHING));
  const row = (r: Row) => {
    const mine = r.site === own, reason = r.reasons[0], busy = r.busy ? `${r.busy === 1 ? "One buyer" : `${r.busy} buyers`} never got in, because another buyer was on it. That says nothing about the website.` : "", shut = r.site === NOTHING ? 0 : shutOut(run, r.site);
    return `<tr${mine ? " class=rf-yours" : ""}><th scope=row><b>${e(call(r.site))}</b>${mine ? " <em>yours</em>" : ""}${reason ? `<p>${told.has(r.site) ? e(reason) : `“${e(reason)}”`}</p>` : ""}${r.site === NOTHING ? "" : `<small>Opened by ${r.visited}.${busy ? ` ${busy}` : ""}${shut ? ` It keeps some pages closed to automated visits, so ${plural(shut, "buyer")} went without them.` : ""}${r.closed ? ` ${e(closedSaid(r))}` : ""}</small>`}</th><td class=rf-long-cell aria-hidden=true><span class=rf-length><i style="width:${pct((r.chosen / Math.max(n, 1)) * 100)}"></i></span></td><td>${r.chosen} of ${n}</td></tr>`;
  };
  return `<table class=rf-battle><tr><th scope=col>Business</th><td aria-hidden=true></td><th scope=col>Chose it</th></tr>${rows.map(row).join("")}</table>`;
}
/** The same trouble in the same words, from several buyers, is one entry. The most common comes first. */
const together = <T extends { issue: string }>(all: T[]): T[][] => [...Map.groupBy(all, (x) => x.issue.toLowerCase().replace(/[\s.!…]+$/, "").replace(/\s+/g, " ")).values()].sort((a, b) => b.length - a.length);
function whyNot(run: Run, from: FaceSource | undefined, still: boolean): string {
  const w = whyNotYou(run), call = nameIn(run);
  if (w.won) return block("Why not you", "", "<p>Every buyer chose yours.</p>");
  const others = w.others.map((r) => `<li>${r.text ? `<b>${e(r.text)}</b>` : ""}<small>${e(r.site ? call(r.site) : "Chose nothing")}, ${r.said.length} of ${w.of}</small>${quotes(run, r.said, from, still, 2)}</li>`).join("");
  const against = w.against.length ? `<ul class=rf-whys>${together(w.against).map((g) => `<li><b>${e(g[0]!.issue)}</b>${g.length > 1 ? `<small>${g.length} of ${w.of} buyers</small>` : ""}${quotes(run, g, from, still, g.length > 1 ? 2 : 1)}</li>`).join("")}</ul>` : `<p class=rf-none-said>${w.lost ? "Those who opened yours and went elsewhere named nothing in their way." : "Nobody opened yours and then went elsewhere."}</p>`;
  return block("Why not you", w.unopened ? `${w.unopened} of ${w.of} never opened yours.` : "Every buyer opened yours.", `<div class=rf-sides><div><h3>Why they went another way</h3><ul class=rf-whys>${others}</ul></div><div><h3>What got in the way on yours</h3>${against}</div></div>`);
}
function better(run: Run): string {
  const all = betterAt(run), own = ownOf(run), call = nameIn(run), who = (ids: string[]) => list.format(ids.map((id) => run.visits.find((v) => v.id === id)!.persona.name.split(" ")[0]!));
  if (!all.length) return "";
  return block(all.every((x) => x.site === own) ? "What yours did better" : "What the others did better", all.every((x) => x.site === own) ? "As buyers who went elsewhere said." : "As buyers said who opened theirs and yours.", `<div class=rf-betters>${all.map((x) => `<div${x.site === own ? " class=rf-yours" : ""}><h3>${x.site === own && all.length > 1 ? "What yours did better" : e(call(x.site))}</h3><ul>${x.what.map((b) => `<li>${e(b.text)} <small>${e(who(b.visitors))}</small></li>`).join("")}</ul></div>`).join("")}</div>`);
}
const where = (f: Finding, i: number, still: boolean) => (still ? `${badge(f, i)}<b>${e(f.title)}</b>` : `<a href="#${e(f.id)}">${badge(f, i)}<b>${e(f.title)}</b></a>`);
function changeFirst(run: Run, n: number, still: boolean): string {
  const all = run.analysis?.findings ?? [];
  return block("What to change first", all.length ? "On your website only, the change that would win the most buyers first." : "", all.length ? `<ol class=rf-first>${all.slice(0, 5).map((f, i) => `<li><h3>${where(f, i, still)}</h3><p>${e(f.recommendation)}</p><small>${e(title("severity", f.severity))}, ${f.visitors.length} of ${plural(n, "buyer")}, ${f.effort} fix</small></li>`).join("")}</ol>` : `<p>${unmet(run) ? UNMET : "Nothing on your website held these buyers back."}</p>`);
}
function decided(run: Run, from: FaceSource | undefined, still: boolean): string {
  const own = ownOf(run), call = nameIn(run);
  const one = ({ v, chose }: ReturnType<typeof choicesIn>[number]) => {
    const p = v.persona, way = wayOf(run, v).filter((s) => s.site !== null), stop = (s: Stop) => { const inside = `${e(call(s.site))} <small>${s.busy ? "busy" : plural(s.steps, "step")}</small>`, cls = `${s.site === own ? " class=rf-yours" : ""}`; return `<li${cls}>${still ? `<span>${inside}</span>` : `<a href="#${v.id}-${s.first + 1}">${inside}</a>`}</li>`; };
    return `<li><div class=rf-who>${portrait(p, from)}<span><b>${e(p.name)}</b><small>${p.age}, ${e(p.occupation)}</small></span></div><div><ol class=rf-way>${way.map(stop).join("") || "<li><span>Looked at the list only</span></li>"}<li class="rf-end-of-way${chose.site === own ? " rf-yours" : ""}"><b>${chose.site ? `Chose ${e(call(chose.site))}` : "Chose nothing"}</b></li></ol><p>“${e(chose.why)}”</p>${chose.unseen || chose.almost ? `<small>${[chose.unseen && "They never opened it.", chose.almost && `${e(call(chose.almost))} came close.`].filter(Boolean).join(" ")}</small>` : ""}</div></li>`;
  };
  return block("How each buyer decided", `The websites they opened, in their order.${still ? "" : " Press one to see what they saw there."}`, `<ul class=rf-ways>${choicesIn(run).map(one).join("")}</ul>`);
}
/** Everything a battle's report shows between its headline and its findings. Nothing for any other test. `still` is for paper, where nothing can be opened. */
export function battleFigures(run: Run, from?: FaceSource, still = false): string {
  const rows = results(run), n = rows.at(-1)?.visited ?? 0, away = neverMet(run), few = [endedEarly(run), tooFew(n)].filter(Boolean).join(" "), call = nameIn(run);
  if (!n) return "";
  return `<style>${battleCss}</style>${block("Who they chose", `They wanted: ${wanted(run)}`, `${table(run, rows, n)}${few ? `<p class=rf-few>${e(few)}</p>` : ""}`)}${whyNot(run, from, still)}${better(run)}${changeFirst(run, n, still)}${decided(run, from, still)}`
    + (away.length ? block("Not visited", "Nobody could choose these, so they don’t count as losing.", `<dl class=rf-away>${away.map((x) => `<div><dt>${e(call(x.site))}</dt><dd>${e(x.why)}</dd></div>`).join("")}</dl>`) : "");
}
/** Only the first table, for a page that shows a part of a report. */
export const choicesTable = (run: Run): string => { const rows = results(run), n = rows.at(-1)?.visited ?? 0; return n ? `<style>${battleCss}</style>${block("Who they chose", `They wanted: ${wanted(run)}`, table(run, rows, n))}` : ""; };

/** The three numbers a deck opens with. */
export function battleFacts(run: Run): [string, string][] {
  const rows = results(run), n = rows.at(-1)?.visited ?? 0, own = rows.find((r) => r.site === ownOf(run)), top = rows.filter((r) => r.site !== NOTHING && r !== own)[0], call = nameIn(run);
  return n ? [[`${own?.chosen ?? 0} of ${n}`, "chose yours"], ...(top ? [[`${top.chosen} of ${n}`, `chose ${call(top.site)}`] as [string, string]] : []), [`${rows.at(-1)!.chosen} of ${n}`, "chose nothing"]] : [];
}
/** Slides of a battle. Their text is escaped here. */
export function battleSlides(run: Run): { heading: string; body: string }[] {
  const rows = results(run), n = rows.at(-1)?.visited ?? 0;
  if (!run.setup.battle || !n) return [];
  const own = ownOf(run), call = nameIn(run), w = whyNotYou(run), more = betterAt(run).filter((x) => x.site !== own);
  return [
    { heading: "Who they chose", body: `<table class="grades battle">${rows.map((r) => `<tr><th>${e(call(r.site))}${r.site === own ? " (yours)" : ""}</th><td><span class=bar><i style="width:${pct((r.chosen / n) * 100)}${r.site === own ? "" : ";background:#8d8f88"}"></i></span></td><td class=num>${r.chosen} of ${n}</td></tr>`).join("")}</table><p class=note>${e([`They wanted: ${wanted(run)}`, ...rows.flatMap((r) => (r.closed ? [`${call(r.site)} ${closedAfter(r.closed.after)}`] : [])), ...neverMet(run).map((x) => `${call(x.site)} couldn’t be visited. ${x.why}`), endedEarly(run), tooFew(n)].filter(Boolean).join(" "))}</p>` },
    { heading: "Why not you", body: !w.won ? `<ul class=works>${w.others.slice(0, 5).map((r) => `<li><b>${e(r.text || `“${r.said[0]!.words}”`)}</b><p>${e(r.site ? call(r.site) : "Chose nothing")}, ${r.said.length} of ${n}</p></li>`).join("")}</ul>` : "<p>Every buyer chose yours.</p>" },
    ...(more.length ? [{ heading: "What the others did better", body: `<ul class=works>${more.slice(0, 5).map((x) => `<li><b>${e(call(x.site))}</b><p>${e(x.what.slice(0, 3).map((b) => b.text).join("; "))}</p></li>`).join("")}</ul>` }] : []),
  ];
}
/** How it was done, in sentences. */
export const battleHow = (maker: string) => `Each buyer got the businesses as a list in an order of their own, and nobody was told whose report this is. Competitors’ websites were visited gently, one buyer at a time, and only where they allow it. No form was sent on any website, search boxes included. ${maker} stopped every final button, so nothing was bought or signed up for.`;

// Without the competitors' names

const LETTERS = "ABCDEFGHIJ";
/** What names a person, a step or a picture, and no business. */
const KEPT = new Set(["id", "persona", "personas", "screenshot", "visitor", "visitors", "understood", "own"]);
const literal = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+").replace(/['’]/g, "['’]");
const word = (t: string) => `(?<![\\p{L}\\p{N}])${literal(t)}(?![\\p{L}\\p{N}])`;
/**
 * The same test with every competitor called “Competitor A”, wherever somebody or something names it, and without any picture of them or of the list they stand on.
 * People shorten a name to its first word or to the address without its end, so those count too, unless the team's own name or what was wanted says the same word.
 * Any other test comes back as it is.
 */
export function withoutCompetitors(run: Run): Run {
  const { battle } = run.setup;
  if (!battle) return run;
  const own = battle.sites.find((s) => s.own)!, others = battle.sites.filter((s) => !s.own), called = new Map(others.map((s, i) => [s.id, `Competitor ${LETTERS[i]}`])), asks = new Map(others.map((s, i) => [s.id, `https://competitor-${LETTERS[i]!.toLowerCase()}.invalid/`]));
  const host = (url: string) => { try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; } }, ours = `${own.name} ${host(own.url)} ${battle.goal}`.toLowerCase(), free = (t: string) => t.length > 3 && !ours.includes(t.toLowerCase());
  const landed = new Map(run.audit?.pages.map((p) => [p.site, host(p.url)])), names: { find: string; to: string | null; long: number }[] = [], firsts: [RegExp, string][] = [];
  const add = (find: string, long: string, to: string | null) => names.push({ find, to, long: long.length });
  // The team's own name stays, also where a competitor's is a part of it.
  for (const t of [own.name, host(own.url)]) if (t.trim()) add(word(t.trim()), t, null);
  for (const s of others) {
    const to = called.get(s.id)!, hosts = new Set([host(s.url), landed.get(s.id) ?? ""].filter(Boolean)), name = s.name.trim(), plain = name.replace(/^the\s+/i, "");
    // An address goes with whatever stands before and behind it.
    for (const h of hosts) if (h !== host(own.url)) { add(`(?:https?:\\/\\/)?(?<![\\p{L}\\p{N}])(?:www\\.)?${literal(h)}(?:\\/[^\\s“”"'’<>]*[^\\s“”"'’<>.,;:!?)])?(?![\\p{L}\\p{N}])`, `https://www.${h}`, to); const label = h.split(".").at(-2)!; if (h.split(".").length === 2 && free(label)) add(word(label), label, to); }
    for (const t of new Set([name, plain])) if (t.length > 1) add(word(t), t, to);
    const first = plain.split(" ")[0]!;
    if (first !== plain && free(first)) firsts.push([new RegExp(`${word(first)}|${word(first.toUpperCase())}`, "gu"), to]);
  }
  names.sort((a, b) => b.long - a.long);
  const all = new RegExp(names.map((n) => `(${n.find})`).join("|"), "giu");
  const swap = (t: string) => firsts.reduce((x, [find, to]) => x.replace(find, to), t.replace(all, (hit, ...groups) => names[groups.slice(0, names.length).findIndex((g) => g !== undefined)]!.to ?? hit));
  const clean = <T,>(x: T): T => (typeof x === "string" ? (swap(x) as T) : Array.isArray(x) ? (x.map((y) => clean(y)) as T) : x && typeof x === "object" ? (Object.fromEntries(Object.entries(x).map(([k, v]) => [k, KEPT.has(k) ? v : clean(v)])) as T) : x);
  const visits = run.visits.map((v) => ({ ...v, steps: v.steps.map((s) => { const at = siteOf(s, run.setup); return at === own.id ? s : { ...s, screenshot: "", pageTitle: at && s.pageTitle !== CLOSED_TITLE ? called.get(at) ?? "" : s.pageTitle, ...(at ? { url: asks.get(at) ?? "", site: at } : {}) }; }) }));
  const pages = run.audit?.pages.filter((p) => p.site === own.id);
  return clean({ ...run, visits, setup: { ...run.setup, battle: { ...battle, sites: battle.sites.map((s) => (s.own ? s : { ...s, name: called.get(s.id)!, url: asks.get(s.id)! })) } }, ...(run.audit ? { audit: { ...run.audit, pages: pages! } } : {}) });
}

/** Drawn with the figures themselves, so every other report stays as it was. */
const battleCss = `.rf-battle{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}.rf .rf-block h2~.rf-battle{margin-top:14px}.rf .rf-battle th,.rf .rf-battle td{padding:12px 14px 12px 0;border-bottom:1px solid var(--line);text-align:left;font-weight:400;vertical-align:top;width:auto}.rf .rf-battle tr:first-child>*{color:var(--muted);font-size:12px;padding:0 14px 8px 0}.rf .rf-battle th:first-child{width:50%;padding-left:10px;overflow-wrap:anywhere}.rf .rf-battle td:last-child,.rf .rf-battle th:last-child{text-align:right;white-space:nowrap;padding-right:10px}.rf-battle td:last-child{font-weight:600}.rf-battle th p{max-width:60ch}.rf-battle em,.rf-yours>h3 em{border:1px solid var(--line);border-radius:6px;padding:0 6px;margin-left:4px}.rf-battle small{display:block;margin-top:2px}.rf .rf-battle .rf-yours>*{background:color-mix(in oklab,var(--wash) 14%,var(--bg))}
.rf .rf-battle .rf-long-cell{width:36%}.rf-length{display:block;height:12px;margin-top:5px;border-radius:4px;background:color-mix(in oklab,var(--text) 7%,transparent);overflow:hidden}.rf-length i{display:block;height:100%;border-radius:4px;background:var(--mid)}.rf-yours .rf-length i{background:var(--good)}.rf .rf-few{margin-top:12px;color:var(--muted)}
.rf .rf-sides{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:24px 40px}.rf-sides h3,.rf-betters h3{font-size:15px;line-height:1.35;font-weight:650;margin:0 0 10px}.rf .rf-whys{display:grid;gap:18px}.rf-whys b,.rf-whys>li>small{display:block;overflow-wrap:anywhere}.rf .rf-heard{display:grid;gap:10px;margin-top:8px}.rf-heard li{display:flex;gap:4px;align-items:flex-start}.rf-heard li>div{min-width:0}.rf-heard p{overflow-wrap:anywhere}.rf-heard a{text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:2px}.rf-rest summary{display:inline-block;cursor:pointer;color:var(--accent);margin-top:8px;list-style:none}.rf-rest summary::-webkit-details-marker{display:none}.rf-rest summary:hover{text-decoration:underline;text-underline-offset:2px}.rf-rest[open] summary{display:none}.rf .rf-none-said{color:var(--muted)}
.rf .rf-betters{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:14px}.rf-betters>div{border:1px solid var(--line);border-radius:12px;padding:14px 16px;min-width:0;break-inside:avoid}.rf-betters>.rf-yours{background:color-mix(in oklab,var(--wash) 14%,var(--bg))}.rf .rf-betters h3{margin-bottom:6px;overflow-wrap:anywhere}.rf-betters li+li{margin-top:6px}
.rf .rf-first{display:grid;gap:18px;margin-top:16px}.rf-first h3{font-size:14px;font-weight:600;margin:0}.rf-first h3 a,.rf-first li>h3{display:flex;gap:10px;align-items:flex-start}.rf-first h3 a:hover b{text-decoration:underline;text-underline-offset:2px}.rf-first p,.rf-first small{display:block;margin-left:34px!important;max-width:72ch}
.rf .rf-ways{border:1px solid var(--line);border-radius:12px}.rf-ways>li{display:grid;grid-template-columns:172px minmax(0,1fr);gap:8px 20px;padding:14px 18px;break-inside:avoid}.rf-ways>li+li{border-top:1px solid var(--line)}.rf-ways .rf-who{align-items:flex-start}.rf-ways>li>div:last-child>p{margin-top:8px;overflow-wrap:anywhere}.rf .rf-way{display:flex;flex-wrap:wrap;gap:6px 0}.rf-way li{display:flex;align-items:center;min-width:0}.rf-way li+li::before{content:"→";content:"→"/"";color:var(--muted);padding:0 7px}.rf-way li>:is(a,span){border:1px solid var(--line);border-radius:8px;padding:2px 8px;overflow-wrap:anywhere;min-width:0}.rf-way a:hover{border-color:var(--muted)}.rf-way .rf-yours>:is(a,span){background:color-mix(in oklab,var(--wash) 24%,var(--bg))}.rf .rf-way .rf-yours small{color:inherit}
.rf .rf-away{display:grid;gap:10px;margin-top:16px}.rf-away dt{font-weight:600}.rf-away dd{color:var(--muted)}
.rf-block{container-type:inline-size}@container (max-width:640px){.rf .rf-sides{grid-template-columns:minmax(0,1fr)}.rf-ways>li{grid-template-columns:minmax(0,1fr);padding:14px}.rf .rf-battle th:first-child{width:62%}.rf .rf-battle .rf-long-cell{width:18%}.rf .rf-battle th,.rf .rf-battle td{padding-right:10px}}
@media print{.rf-battle tr,.rf-first li,.rf-whys>li,.rf-heard li{break-inside:avoid}.rf-sides h3{break-after:avoid}}`;
