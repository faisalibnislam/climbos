// What the steps already say once they are counted: where people clicked, how far they got, who reached the goal, and why a problem ranks where it does.
// No Claude here. Every number comes from the visit records.
import { block, escapeHtml as e, mark, pct, plural, portrait, reportWords, type FaceSource } from "./figures.ts";
import { judged } from "./ad.ts";
import { anyClickLeadsOn, kindOf, leaveTitle } from "./kinds/index.ts";
import { outOfCharacter } from "./character.ts";
import { fileOrder, scenePage } from "./pages.ts";
import { countedIn, marksOf } from "./counted.ts";
import { byParts } from "./staying.ts";
import { dropOffs, dropText } from "./summary.ts";
import { completed, hostOf, isFriction, madeSince, title, viewport, type Audit, type Check, type CheckArea, type Device, type Finding, type FindingArea, type Leave, type Run, type Step, type Visit } from "./types.ts";

// Page maps

type Spot = { visitor: Visit; step: Step; /** Percent of the page's width. */ x: number; /** In the page's own pixels, from its top. */ y: number; kind: "click" | "dead" | "final" | "trouble" | "pause" };
export type PageMap = {
  /** Its place in a document's own order. */ order: number | null; key: string; /** Empty for a page climbOS made up: its title says what it is. */ path: string; title: string; device: Device; /** Zoomed pages are laid out differently, so they get a map of their own. */ zoomed: boolean;
  width: number; /** As far down as anyone got. */ height: number; /** The page's full height, when it was recorded. */ full: number | null;
  shots: { name: string; top: number; height: number }[]; spots: Spot[]; /** How far down each visitor got, in pixels. */ reach: { visitor: Visit; bottom: number }[];
};
const NEGATIVE = ["confused", "frustrated", "suspicious", "bored"];
/** The part of an address that names the page, without the site's own host. */
export function pathOf(url: string, home: string) {
  const at = /^[a-z]+:\/\/([^/?#]*)([^?#]*)/i.exec(url), host = (at?.[1] ?? "").replace(/^www\./, "");
  return (host.split(":")[0] === home ? "" : host) + (at?.[2] || "/");
}
/** The part after # when a site swapped its whole screen for it. A jump down an ordinary page is still that page. */
const viewOf = (s: Step) => (s.scrolled === 0 && s.pageHeight && s.windowHeight && s.pageHeight <= s.windowHeight * 1.05 ? /#.+$/.exec(s.url)?.[0] ?? "" : "");
/** Nothing when each person saw their own version: one person's screen would then carry everyone's clicks. */
export function pageMaps(run: Run): PageMap[] {
  if (kindOf(run.setup).rotates || byParts(run)) return [];
  const home = hostOf(run.setup.url), maps = new Map<string, PageMap & { seen: Map<string, number>; at: { name: string; top: number; height: number }[] }>();
  for (const v of completed(run)) v.steps.forEach((s, i) => {
    // Someone who heard the page saw none of it.
    if (s.heard !== undefined) return;
    const size = viewport(v.device), before = v.steps[i - 1];
    // Older tests didn't keep the scroll position. Only a page that has just opened is known to be at its top.
    const known = s.scrolled !== undefined && s.windowHeight !== undefined, fresh = !before || (before.url !== s.url && before.act.action !== "back");
    if (!known && !fresh) return;
    const top = s.scrolled ?? 0, view = s.windowHeight ?? size.height, zoomed = v.persona.need === "lowVision", path = pathOf(s.url, home) + viewOf(s), scene = scenePage(run.setup, s.url), key = `${path}|${v.device}|${zoomed}`;
    const m: PageMap & { seen: Map<string, number>; at: PageMap["shots"] } = maps.get(key) ?? { order: fileOrder(run.setup, s.url), key, path: scene ? "" : path, title: scene ?? (s.pageTitle || path), device: v.device, zoomed, width: Math.round((size.width * view) / size.height), height: 0, full: null, shots: [], spots: [], reach: [], seen: new Map(), at: [] };
    maps.set(key, m);
    m.height = Math.max(m.height, top + view);
    if (s.pageHeight) m.full = Math.max(m.full ?? 0, s.pageHeight);
    m.seen.set(v.id, Math.max(m.seen.get(v.id) ?? 0, top + view));
    if (s.screenshot) m.at.push({ name: s.screenshot, top, height: view });
    const point = s.point && { x: (s.point[0] / size.width) * 100, y: top + (s.point[1] / size.height) * view };
    if (point && s.act.action === "click") m.spots.push({ visitor: v, step: s, ...point, kind: s.stoppedAt != null ? "final" : s.nothingHappened ? "dead" : "click" });
    // Pointing at something or waiting is a pause: the visitor looked there without clicking.
    if (point && (s.act.action === "hover" || s.act.action === "wait")) m.spots.push({ visitor: v, step: s, ...point, kind: "pause" });
    if (NEGATIVE.includes(s.act.mood) || s.act.issue) m.spots.push({ visitor: v, step: s, ...(point ?? { x: 2.5, y: top + view / 2 }), kind: "trouble" });
  });
  const all = run.visits;
  // When parts of a page opened as screens of their own, how much of it nobody saw isn't known.
  for (const m of maps.values()) if (m.path && !m.path.includes("#") && [...maps.values()].some((x) => x.device === m.device && x.zoomed === m.zoomed && x.path.startsWith(`${m.path}#`))) m.full = null;
  return [...maps.values()].map(({ seen, at, ...m }) => {
    // The page is put together from what visitors saw: as few pictures as cover everything, top to bottom.
    const shots: PageMap["shots"] = [];
    for (let edge = 0; edge < m.height - 20;) {
      const next = at.filter((a) => a.top <= edge + 1 && a.top + a.height > edge + 20).sort((a, b) => b.top + b.height - (a.top + a.height))[0] ?? at.filter((a) => a.top > edge).sort((a, b) => a.top - b.top)[0];
      if (!next) break;
      shots.push(next);
      edge = next.top + next.height;
    }
    return { ...m, shots, reach: [...seen].map(([id, bottom]) => ({ visitor: all.find((v) => v.id === id)!, bottom })).sort((a, b) => b.bottom - a.bottom) };
  }).sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || b.reach.length - a.reach.length || b.spots.length - a.spots.length);
}

/** Where the number of people still with you drops, at most `most` lines and never two close together. */
export function reachLines(m: PageMap, most = 6) {
  const of = m.reach.length, out: { y: number; left: number; of: number }[] = [];
  for (const y of [...new Set(m.reach.map((r) => r.bottom))].sort((a, b) => a - b)) {
    const left = m.reach.filter((r) => r.bottom >= y).length, last = out.at(-1);
    if (last && y - last.y < m.height * 0.07) { if (left < last.left) Object.assign(last, { y, left }); continue; }
    out.push({ y, left, of });
  }
  return out.slice(-most);
}

/** Marks that fall on the same place become one with a number, so ten clicks on one button read as ten. */
function gather(spots: Spot[], m: PageMap) {
  const groups: Spot[][] = [], near = m.width * 0.025;
  for (const s of spots) {
    const g = groups.find((x) => x[0]!.kind === s.kind && Math.hypot(((x[0]!.x - s.x) / 100) * m.width, x[0]!.y - s.y) < near);
    if (g) g.push(s); else groups.push([s]);
  }
  return groups;
}
const KIND = { click: "Clicked", dead: "Clicked, and nothing happened", final: "Pressed a final button", trouble: "Got stuck or annoyed", pause: "Paused or pointed here" } as const;
const first = (v: Visit) => v.persona.name.split(" ")[0]!;

/** Where clicks and pauses gather on a page: a few wide groups, each with how many actions fell in it. */
export function attention(m: PageMap) {
  const groups: { x: number; y: number; n: number; clicks: number; pauses: number; trouble: number }[] = [], near = m.width * 0.06;
  // Trouble without a point is drawn at the edge of the screen; it says nothing about where anyone looked.
  for (const s of m.spots.filter((x) => x.step.point)) {
    const g = groups.find((x) => Math.hypot(((x.x - s.x) / 100) * m.width, x.y - s.y) < near);
    const add = { clicks: s.kind === "pause" || s.kind === "trouble" ? 0 : 1, pauses: s.kind === "pause" ? 1 : 0, trouble: s.kind === "trouble" ? 1 : 0 };
    if (g) { g.x = (g.x * g.n + s.x) / (g.n + 1); g.y = (g.y * g.n + s.y) / (g.n + 1); g.n++; g.clicks += add.clicks; g.pauses += add.pauses; g.trouble += add.trouble; } else groups.push({ x: s.x, y: s.y, n: 1, ...add });
  }
  return groups.sort((a, b) => b.n - a.n);
}
function heat(m: PageMap) {
  const all = attention(m), most = Math.max(1, ...all.map((g) => g.n));
  return all.map((g) => `<i class=rf-heat style="left:${pct(g.x)};top:${pct((g.y / m.height) * 100)};--s:${(Math.sqrt(g.n / most) * 4).toFixed(2)}" aria-label="${e(`${g.n} actions here: ${g.clicks} clicks, ${g.pauses} pauses, ${g.trouble} moments of trouble`)}">${g.n}</i>`).join("");
}

export type PictureSource = (name: string) => string | undefined;
function map(run: Run, m: PageMap, id: string, picture: PictureSource, o: { still: boolean; open: boolean }) {
  const n = m.reach.length, w = reportWords(run), label = (k: Spot["kind"]) => (k === "final" && (w.inbox || w.scene) ? w.pressed : KIND[k]), place = (y: number) => pct((y / m.height) * 100), count = (k: Spot["kind"]) => m.spots.filter((s) => s.kind === k).length;
  const spot = (g: Spot[]) => {
    const s = g[0]!, says = `${label(s.kind)}: ${[...new Set(g.map((x) => x.visitor.persona.name))].join(", ")}`;
    const look = `class="rf-spot rf-${s.kind}${s.x > 55 ? " rf-late" : ""}" style="left:${pct(s.x)};top:${place(s.y)}"`, inside = g.length > 1 ? g.length : s.kind === "dead" ? "×" : "";
    if (o.still) return `<span ${look}>${inside}</span>`;
    return `<a ${look} href="#${s.visitor.id}-${s.step.index + 1}" aria-label="${e(says)}">${inside}<span class=rf-tip><b>${e(label(s.kind))}</b>${g.slice(0, 3).map((x) => `<span>${e(first(x.visitor))}: ${e(s.kind === "trouble" ? x.step.act.issue || x.step.act.comment : x.step.act.target || x.step.act.comment)}</span>`).join("")}${g.length > 3 ? `<span>and ${g.length - 3} more</span>` : ""}</span></a>`;
  };
  const lines = reachLines(m), rest = m.full && m.full > m.height * 1.05 ? Math.round((1 - m.height / m.full) * 100) : 0;
  const body = `<div class="rf-sheet rf-${m.device}" style="aspect-ratio:${m.width}/${Math.round(m.height)}">${m.shots.map((s) => { const src = picture(s.name); return src ? `<img alt="" loading=lazy src="${e(src)}" style="top:${place(s.top)};height:${place(s.height)}">` : ""; }).join("")}${lines.map((l) => `<i class=rf-line style="top:${place(l.y)}"><span>${l.left} of ${l.of} got this far</span></i>`).join("")}${heat(m)}${gather(m.spots.filter((s) => s.kind !== "trouble"), m).map((g) => spot(g)).join("")}${gather(m.spots.filter((s) => s.kind === "trouble"), m).map((g) => spot(g)).join("")}</div>`;
  const name = `${title("device", m.device)}${m.zoomed ? ", page zoomed to 150%" : ""}`;
  const note = `${plural(n, w.one)} here, ${plural(count("click") + count("dead") + count("final"), "click")}${count("dead") ? `, ${count("dead")} did nothing` : ""}`;
  const pick = o.still ? "" : `<div class=rf-pick role=radiogroup aria-label="What to show"><label><input type=radio name="${id}" value=clicks checked>Clicks</label><label><input type=radio name="${id}" value=trouble>Trouble</label><label><input type=radio name="${id}" value=heat>Attention</label></div>`;
  const tail = `<p class=rf-note>Where ${plural(completed(run).length, w.simulated)} clicked. Not real traffic.${rest ? ` Nobody saw the last ${rest}% of this page.` : ""}</p>`;
  const top = `<b>${e(m.title)}</b><small>${m.path ? `${e(m.path)} · ` : ""}${e(name)}</small><small>${note}</small>`;
  return o.still ? `<div class=rf-map><p class=rf-top>${top}</p>${body}${tail}</div>` : `<details class=rf-map name=rf-maps${o.open ? " open" : ""}><summary class=rf-top>${top}</summary>${pick}<div class=rf-window>${body}</div>${tail}</details>`;
}
/** Each page as visitors saw it, with their clicks on it. */
export function maps(run: Run, picture: PictureSource, o: { still?: boolean; most?: number } = {}) {
  const all = pageMaps(run).slice(0, o.most ?? 12);
  if (!all.length) return "";
  const old = completed(run).every((v) => v.steps.every((s) => s.scrolled === undefined)), key = `<ul class=rf-key><li><i class="rf-spot rf-click"></i>Click</li><li><i class="rf-spot rf-dead">×</i>Click that did nothing</li><li><i class="rf-spot rf-final"></i>${reportWords(run).inbox ? "Send" : reportWords(run).pressed === "Posted a comment" ? "Post" : "Final button"}, stopped before it was sent</li><li><i class="rf-spot rf-trouble"></i>Confused or annoyed</li></ul>`;
  const scene = kindOf(run.setup).type !== "page" && scenePage(run.setup, run.setup.url) !== null;
  return block(scene ? `What ${reportWords(run).many} saw and clicked` : `Where ${reportWords(run).many} clicked`, `Each ${scene ? "one" : "page"} is put together from the screens they saw.${o.still ? "" : " Point at a mark to read it, or click it to open that step. Attention shows where clicks and pauses gather, with how many fell there."}${old ? ` This test is from before scroll positions were kept, so it shows the first screen of each${scene ? "" : " page"}.` : ""}`, `${key}<div class=rf-maps>${all.map((m, i) => map(run, m, `map${i}`, picture, { still: o.still ?? false, open: i === 0 })).join("")}</div>`);
}

// The path to the goal

export type GoalPath = { stages: { title: string; note?: string; who: Visit[] }[]; /** Null when nothing says what counts as success. */ got: Visit[] | null; said: Visit[]; firstClicks: { target: string; who: Visit[]; got: number }[] };
export function goalPath(run: Run): GoalPath | null {
  // On uploaded screens every click leads to the next one, so everyone gets to the end.
  if (madeSince(run, 4) && anyClickLeadsOn(run.setup)) return null;
  const done = completed(run), goal = run.setup.goal;
  if (run.setup.mode !== "task" || !done.length) return null;
  const pressed = done.filter((v) => v.steps.some((s) => s.stoppedAt != null)), form = done.filter((v) => v.steps.some((s) => s.act.action === "type" || s.act.action === "choose" || s.stoppedAt != null)), named = goal?.page || goal?.text;
  const reached = done.filter((v) => v.reachedAt !== undefined), got = named ? reached : pressed.length ? pressed : null;
  const w = reportWords(run), stages: GoalPath["stages"] = [{ title: w.site ? "Opened the site" : `Opened the ${w.thing}`, who: done }, { title: "Went past the first page", who: done.filter((v) => new Set(v.steps.map((s) => s.url.split("#")[0])).size > 1) }];
  if (named) stages.push({ title: goal!.page ? "Found the right page" : "Saw the right words", note: [goal!.page, goal!.text && `“${goal!.text}”`].filter(Boolean).join(", "), who: reached });
  if (form.length) stages.push({ title: "Used a form", who: form });
  if (pressed.length) stages.push({ title: w.inbox ? "Pressed Send" : "Pressed the last button", who: pressed });
  const firsts = new Map<string, Visit[]>();
  for (const v of done) { const s = v.steps.find((x) => x.act.action === "click"); if (s) { const t = s.act.target || "Something without a name"; firsts.set(t, [...(firsts.get(t) ?? []), v]); } }
  return { stages, got, said: done.filter((v) => v.interview!.task_outcome === "completed"), firstClicks: [...firsts].map(([target, who]) => ({ target, who, got: got ? who.filter((v) => got.includes(v)).length : 0 })).sort((a, b) => b.who.length - a.who.length) };
}
/** Who got how far, and what stopped the others, in their words. People, never a rate. */
export function goal(run: Run, from?: FaceSource) {
  const p = goalPath(run);
  if (!p) return "";
  const n = completed(run).length, faces = (who: Visit[]) => `<span class=rf-crowd>${who.slice(0, 14).map((v) => `${portrait(v.persona, from, "rf-small-face")}<span class=rf-sr>${e(v.persona.name)}</span>`).join("")}${who.length > 14 ? `<small>and ${who.length - 14} more</small>` : ""}</span>`;
  const drops = dropOffs(p), steps = `<ol class=rf-steps>${p.stages.map((s, i) => `<li><b>${s.who.length}<small> of ${n}</small></b><span>${e(s.title)}${s.note ? `<small>${e(s.note)}</small>` : ""}${dropText(drops[i]!) ? `<small class=rf-drop>${e(dropText(drops[i]!))}</small>` : ""}</span>${faces(s.who)}</li>`).join("")}</ol>`;
  const both = `<p class=rf-said><b>${p.said.length} of ${n}</b> said they did it. ${p.got ? `<b>${p.got.length} of ${n}</b> ${run.setup.goal?.page || run.setup.goal?.text ? "got there" : reportWords(run).inbox ? "pressed Send" : "pressed a final button"}.` : "Name the page or words that count as success, and the next test shows who got there."}</p>`;
  const not = p.got && completed(run).filter((v) => !p.got!.includes(v));
  const out = not?.length ? `<h3>What stopped the others</h3><ul class=rf-out>${not.slice(0, 8).map((v) => { const last = v.steps.at(-1)!, scene = scenePage(run.setup, last.url); return `<li>${portrait(v.persona, from, "rf-small-face")}<div><b>${e(v.persona.name)}</b> <small>${e(leaveTitle(run.setup, v.leaveReason).toLowerCase())}, ${scene ? `last page: ${e(scene)}` : `at ${e(last.pageTitle || pathOf(last.url, hostOf(run.setup.url)))}`}</small><p>“${e(v.interview!.worst || last.act.comment)}”</p></div></li>`; }).join("")}</ul>` : "";
  const clicks = p.firstClicks.length ? `<h3>Their first click</h3><div class=rf-units>${p.firstClicks.slice(0, 6).map((c) => `<div><span>${e(c.target)}</span><span class=rf-marks aria-hidden=true>${c.who.map((v) => mark(p.got?.includes(v) ? "good" : "mid")).join("")}</span><b>${c.who.length}</b></div>`).join("")}</div>${p.got ? `<ul class=rf-key><li>${mark("good")}Got there</li><li>${mark("mid")}Didn’t</li></ul>` : ""}` : "";
  return block("The path to the goal", run.setup.task, `${both}${steps}${out}${clicks}`, "rf-goal");
}

// Why a problem ranks where it does

const MEASURES: Partial<Record<FindingArea, CheckArea[]>> = { accessibility: ["accessibility"], performance: ["speed"], forms: ["forms"], navigation: ["links"] };
/** What a finding has to talk about for a check to have measured it, by check. Used when the second look named none. */
const SPEAKS: Record<string, RegExp> = {
  contrast: /\bcontrast\b|\b(faint|pale)\b|\btoo light\b/i, broken: /\b(broken|dead) links?\b|\blinks? (is|are) (broken|dead)\b|\b404\b|page (was )?not found/i,
  alt: /\balt text\b|\bimage descriptions?\b/i, labels: /\bunlabell?ed\b|\b(no|without|missing) labels?\b/i,
};
/** A failed check that measures the same thing. Since engine 4 the second look names it, or the words match. Older reports tied a finding to any failed check of its area. */
export function measuredBy(run: Run, f: Finding): Check | null {
  if (madeSince(run, 4)) {
    const failed = (run.audit?.checks ?? []).filter((c) => c.result === "fail");
    return (f.check ? failed.find((c) => c.id === f.check) : failed.find((c) => SPEAKS[c.id]?.test(`${f.title} ${f.detail}`))) ?? null;
  }
  const areas = MEASURES[f.area] ?? [];
  return run.audit?.checks.find((c) => areas.includes(c.area) && c.result === "fail") ?? null;
}
export type Why = { points: string[]; confidence: string };
/** How people left over the thing itself, when it wasn't hard to use. */
const LEFT_OVER: [Leave, string][] = [["lost_trust", "over trust"], ["too_expensive", "over the price"], ["bored", "out of boredom"]];
export function why(run: Run, f: Finding): Why {
  const parts = byParts(run);
  const done = completed(run), n = done.length, who = done.filter((v) => f.visitors.includes(v.id)), home = parts ? "" : hostOf(run.setup.url);
  const m = f.measured, w = reportWords(run);
  // In a measured report, a visit that stopped without leaving over a problem (it gave up, or missed the goal) must not follow "None of them left over a problem."
  const quiet = m && m.stopped > 0 ? null : who.length === 1 ? "They didn’t leave over it." : "None of them left over a problem.";
  const left = [[who.filter((v) => isFriction(v.leaveReason)).length, parts ? "because something put them off" : "because something was hard"] as const, ...LEFT_OVER.map(([l, how]) => [who.filter((v) => v.leaveReason === l).length, how] as const)].filter(([count]) => count);
  const [first, ...others] = left.map(([count, how], i) => i ? `${count} ${how}` : `${who.length === 1 ? "They" : `${count === who.length ? "All" : count} of them`} left ${how}`), last = others.pop();
  const points = [`${who.length} of ${plural(n, w.one)} hit it.`, first ? `${[first, ...others].join(", ")}${last ? ` and ${last}` : ""}.` : quiet ?? ""].filter(Boolean);
  // Nobody can leave a test that only asks, so that says nothing here.
  if (countedIn(run)) points.splice(1);
  if (f.before?.length) points.push(`It was there in ${plural(f.before.length, "earlier test")} too.`);
  const at = f.evidence.flatMap((x) => { const s = run.visits.find((v) => v.id === x.visitor)?.steps[x.step]; return s ? [s] : []; }), page = (s: Step) => (parts ? s.url : pathOf(s.url, home)), pages = new Set(at.map(page));
  const saw = done.filter((v) => v.steps.some((s) => pages.has(page(s)))).length;
  // The steps are examples. When fewer opened those pages than hit the problem, it's on other pages too.
  if (pages.size && saw >= who.length && !countedIn(run)) { const all = `${saw === n && n > 1 ? `all ${n}` : `${saw} of ${n}`} ${n === 1 ? w.one : w.many} ${parts ? "reached" : "opened"}`, [on, one] = parts ? ["in", "part"] : ["on", "page"]; points.push(pages.size > 1 ? `It’s ${on} ${pages.size} ${one}s, and ${all} at least one of them.` : `It’s ${on} a ${one} ${all}.`); }
  const check = measuredBy(run, f), dead = at.some((s) => s.nothingHappened), proof = dead ? "a recorded click that did nothing" : check ? `a measurement: ${check.title.toLowerCase()}` : null;
  // Reports since engine 3 rank a finding by what happened. Older ones have no `measured`, so their text is as it was.
  if (m) {
    const odd = new Set(outOfCharacter(run).map((o) => o.visit)), few = who.filter((v) => odd.has(v.id)).length;
    if (few) points.push(few === 1 ? "1 of them acted out of character and counts half." : `${few} of them acted out of character and count half.`);
  }
  if (m && countedIn(run)) points.push(`Severity comes from how many hit it.${m.writer !== f.severity ? ` The report’s writer rated it ${title("severity", m.writer).toLowerCase()}.` : ""}`);
  else if (m) points.push(`Severity comes from what happened: ${m.hit} hit it and ${m.stopped} ${parts ? "stopped over it" : "couldn’t go on"}.${m.writer !== f.severity ? ` The report’s writer rated it ${title("severity", m.writer).toLowerCase()}.` : ""}`);
  return { points, confidence: `Seen by ${plural(who.length, w.one)}${proof ? ` and confirmed by ${proof}` : ""}.` };
}

// Words and trust

export type Word = { word: string; who: Visit[]; pages: string[] };
/** The word alone, without what somebody said about it: `"skeg": no idea what that is` is “skeg”. */
function wordAlone(raw: string): string {
  const t = raw.trim().replace(/\s+/g, " "), inside = /^[“"'‘]([^”"’]{2,60})[”"'’]/.exec(t)?.[1] ?? /^([^:–—]{2,60}?)\s*(?::\s|\s[–—-]\s)/.exec(t)?.[1];
  return (inside ?? t).replace(/^[“"'‘]+|[”"'’.]+$/g, "").replace(/\s*\(.*\)$/, "").trim();
}
/** How two people's words for the same thing are told to be one: without case and an article in front. */
const wordKey = (word: string) => word.toLowerCase().replace(/[“”"„«».,;:!?…]+/g, " ").replace(/\s+/g, " ").trim().replace(/^(?:the|a|an)\s+(?=\S)/, "") || word.toLowerCase();
export function confusingWords(run: Run): Word[] {
  const found = new Map<string, Word>();
  for (const v of completed(run)) for (const raw of v.interview!.confusing_words) {
    const word = wordAlone(raw), own = wordKey(word);
    if (!word || word.length > 60) continue;
    // Of a few words together, the shorter one says it: “the cake corner left there” and “the cake corner left there at the end”.
    const key = [...found.keys()].find((k) => { const [short, long] = k.length < own.length ? [k, own] : [own, k]; return short === long || (short.split(" ").length > 2 && ` ${long} `.includes(` ${short} `)); }) ?? own;
    const w = found.get(key) ?? { word, who: [], pages: (run.audit?.pages ?? []).filter((p) => p.text.toLowerCase().includes(word.toLowerCase())).map((p) => p.title || p.url) };
    if (!w.who.includes(v)) w.who.push(v);
    // The checked text has only what a page showed when it opened. The visitor may have met the word later and said so.
    if (!w.pages.length) w.pages = [...new Set(v.steps.filter((s) => `${s.act.comment} ${s.act.issue}`.toLowerCase().includes(word.toLowerCase())).map((s) => s.pageTitle || s.url))];
    found.set(key, w);
  }
  return [...found.values()].sort((a, b) => b.who.length - a.who.length || b.pages.length - a.pages.length);
}
export const trustTitles = { contact: "A way to get in touch", company: "Who runs it: a legal name or copyright line", prices: "Prices", returns: "Returns or cancelling", reviews: "Reviews with a date" } as const;
const STREET = /\b\d{1,5} (?:[A-Z][\w.'’-]* ){1,4}(?:Street|St|Road|Rd|Avenue|Ave|Lane|Ln|Boulevard|Blvd|Drive|Way)\b/;
/** How far from the end of a page's words its footer still counts, in characters. A cookie notice or a chat button can come after it. */
const FOOT = 800;
/** What the check read on the pages, seen by visitors or not: each reason to trust it, where it is and what it says. The report's writer must not call any of it missing. */
export function foundOnPages(audit: Audit): string[] {
  const texts = audit.pages.map((p) => ({ name: p.title || p.url, text: p.text.replace(/\s+/g, " ") }));
  /** Whether three pages or more end with the words. That is a footer, whatever the page is built with. */
  const atFoot = (words: string) => words !== "" && texts.filter((p) => { const at = p.text.lastIndexOf(words); return at > p.text.length / 2 && p.text.length - at <= FOOT; }).length > 2;
  /** Every page the words are on, three by name, so nobody advises adding them where they already are. */
  const where = (words: string, first: string) => {
    const on = [...new Set([first, ...(words ? texts.filter((p) => p.text.includes(words)).map((p) => p.name) : [])])], more = on.length - 3;
    return `${more > 0 ? `${on.slice(0, 3).join(", ")} and ${plural(more, "more page")}` : on.length > 1 ? `${on.slice(0, -1).join(", ")} and ${on.at(-1)}` : first}${atFoot(words) ? ", in the footer already" : ""}`;
  };
  const signs = (audit.trust ?? []).filter((t) => t.page), lines = signs.map((t) => `${trustTitles[t.id]}${t.example ? `: “${t.example}”` : ""}, on ${where(t.example, t.page)}`);
  // A page gives one way to get in touch, the first it shows, so a street address after an email would be lost.
  if (audit.trust) for (const p of texts) {
    const street = STREET.exec(p.text)?.[0];
    if (!street) continue;
    if (!signs.some((t) => t.example.includes(street))) lines.push(`A street address: “${street}”, on ${where(street, p.name)}`);
    break;
  }
  return lines;
}
export function wordsAndTrust(run: Run) {
  // A story has no signs of who runs it. What people doubted in it stands with the words that lost them.
  if (byParts(run)) {
    const counted = countedIn(run), lost = confusingWords(run).slice(0, 12), doubts = completed(run).filter((v) => v.interview!.trust <= 2 && v.interview!.trust_reason).slice(0, 3);
    const words = lost.length ? `<div><h3>Words that lost people</h3><table class=rf-words><tr><th>Word</th><th>${reportWords(run).People}</th></tr>${lost.map((x) => `<tr><td><b>${e(x.word)}</b></td><td>${x.who.length}</td></tr>`).join("")}</table></div>` : "";
    const doubted = doubts.length ? `<div><h3>${counted ? marksOf(run)!.doubted : "What they didn’t believe"}</h3>${doubts.map((v) => `<blockquote>“${e(v.interview!.trust_reason)}” <small>${e(v.persona.name)}, ${counted ? "" : "believed it "}${v.interview!.trust} of 5</small></blockquote>`).join("")}</div>` : "";
    return words || doubted ? block(counted ? "Words and doubts" : "Words and belief", "", `<div class=rf-two>${words}${doubted}</div>`) : "";
  }
  const words = confusingWords(run).slice(0, 12), trust = run.audit?.trust, w = reportWords(run);
  // Words inside a picture are never read, so a scene only says that they weren't in the text.
  const elsewhere = w.serp ? "Not in the ad’s own words" : w.scene ? "Not in the text that was checked" : "Not in the text of the checked pages";
  const table = words.length ? `<div><h3>Words that confused people</h3><table class=rf-words><tr><th>Word</th><th>${w.People}</th><th>Seen on</th></tr>${words.map((w) => `<tr><td><b>${e(w.word)}</b></td><td>${w.who.length}</td><td>${e(w.pages.slice(0, 2).join(", ") || elsewhere)}</td></tr>`).join("")}</table></div>` : "";
  const lows = judged(run).filter((v) => v.interview!.trust <= 2 && v.interview!.trust_reason).slice(0, 3);
  const signs = trust ? `<div><h3>Reasons to trust the ${w.thing}</h3><ul class=rf-signs>${trust.map((t) => `<li>${mark(t.page ? "good" : "mid")}<div><b>${trustTitles[t.id]}</b><small>${t.page ? `Found on ${e(t.page)}${t.example ? `: ${e(t.example)}` : ""}` : `Not found on the ${plural(run.audit!.pages.length, "page")} that ${run.audit!.pages.length === 1 ? "was" : "were"} checked`}</small></div></li>`).join("")}</ul>${lows.map((v) => `<blockquote>“${e(v.interview!.trust_reason)}” <small>${e(v.persona.name)}, trust ${v.interview!.trust} of 5</small></blockquote>`).join("")}</div>` : "";
  return table || signs ? block("Words and trust", "", `<div class=rf-two>${table}${signs}</div>`) : "";
}

/** What the second look went back to. */
export const lookedAt = (run: Pick<Run, "setup">) => (byParts(run) ? "those parts" : "the screens");
export const whyHtml = (run: Run, f: Finding) => { const w = why(run, f); return `<p class=rf-why><b>Why it ranks here</b> ${e(w.points.join(" "))} <em>${e(w.confidence)}${f.shown === "yes" ? ` A second look at ${lookedAt(run)} agreed.` : f.shown === "partly" ? ` A second look agreed in part${f.shownWhy ? `: ${e(f.shownWhy)}` : "."}` : ""}</em></p>`; };
/** The findings a second look couldn't confirm. Not deleted, because a screen doesn't show everything. */
/** The line under "Check with people". Since engine 3 a finding also moves there when no quote and screen back it up. */
export const unsureNote = (run: Pick<Run, "engine" | "setup">) => byParts(run) ? "These were written down, but the parts and quotes they point to couldn’t confirm them. They may still be true." : madeSince(run, 3) ? "These were written down, but the screens and quotes couldn’t confirm them. They may still be true." : "These were written down, but a second look at the screens couldn’t confirm them. They may still be true.";
export const unsure = (run: Run) => { const all = run.analysis?.unsure ?? []; return all.length ? block("Check with people", unsureNote(run), `<ul class=rf-ask>${all.map((f) => `<li><b>${e(f.title)}</b><p>${e(f.detail)}</p>${f.shownWhy ? `<small>${e(f.shownWhy)}</small>` : ""}</li>`).join("")}</ul>`) : ""; };

export const insightCss = `
.rf h3{font-size:15px;font-weight:650;margin:22px 0 8px}.rf-two>div>h3:first-child{margin-top:0}
.rf-maps{display:grid;gap:10px}.rf-map{border:1px solid var(--line);border-radius:12px;min-width:0}.rf .rf-top{display:grid;gap:1px;padding:14px 18px;margin:0}summary.rf-top{cursor:pointer;display:block;position:relative;padding-right:48px;color:var(--text)}summary.rf-top::-webkit-details-marker{display:none}summary.rf-top::after{content:"";position:absolute;right:22px;top:50%;width:8px;height:8px;margin-top:-6px;border:solid var(--muted);border-width:0 2px 2px 0;transform:rotate(45deg)}[open]>summary.rf-top::after{transform:rotate(225deg);margin-top:-2px}.rf-top b,.rf-top small{display:inline-block}.rf-top b{margin-right:10px}.rf-top small{margin-right:14px}.rf-map>.rf-note{padding:10px 18px 16px;max-width:none}
.rf-window{max-height:780px;overflow:auto;background:var(--fill);border-block:1px solid var(--line);padding:18px}.rf-sheet{position:relative;margin:0 auto;width:100%;max-width:820px;background:repeating-linear-gradient(135deg,var(--fill) 0 8px,var(--bg) 8px 16px);outline:1px solid var(--line);overflow:clip;overflow-clip-margin:0 260px}.rf-sheet.rf-phone{max-width:360px}.rf-sheet img{position:absolute;left:0;width:100%;display:block}
.rf-line{position:absolute;left:0;right:0;border-top:2px dashed var(--accent);transform:translateY(-2px)}.rf-line span{position:absolute;right:0;bottom:0;background:var(--accent);color:var(--on);font:600 12px/1 inherit;font-size:12px;font-style:normal;padding:5px 8px;border-radius:6px 0 0 0;white-space:nowrap}
.rf-spot{display:grid;place-items:center;width:22px;height:22px;border-radius:50%;background:var(--accent);color:var(--on)!important;font:700 12px/1 system-ui;box-shadow:0 0 0 2px var(--bg)}.rf-sheet .rf-spot{position:absolute;margin:-11px 0 0 -11px}.rf-sheet .rf-spot:hover,.rf-sheet .rf-spot:focus-visible{z-index:6}.rf-spot.rf-dead{background:var(--bad)}.rf-spot.rf-final{box-shadow:0 0 0 2px var(--bg),0 0 0 5px var(--good)}.rf-spot.rf-trouble{border-radius:4px;background:var(--warn)}.rf-key .rf-spot{width:14px;height:14px;font-size:10px;box-shadow:none}.rf-key .rf-final{box-shadow:0 0 0 1.5px var(--bg),0 0 0 3.5px var(--good)}
.rf-sheet .rf-tip{text-align:left;font-weight:400;font-family:inherit}.rf-tip>span{display:block}.rf-spot:hover .rf-tip,.rf-spot:focus-visible .rf-tip{visibility:visible;opacity:1}.rf-sheet .rf-trouble{display:none}.rf-map:has([value=trouble]:checked) .rf-trouble{display:grid}.rf-map:has([value=trouble]:checked) .rf-spot:not(.rf-trouble){display:none}
.rf-pick{display:inline-flex;gap:2px;margin:0 18px 14px;padding:2px;border-radius:8px;background:var(--fill)}.rf-pick label{position:relative;padding:5px 12px;border-radius:6px;cursor:pointer;font-size:13px}.rf-pick label:has(:checked){background:var(--bg);box-shadow:0 0 0 1px var(--line);font-weight:600}.rf-pick input{position:absolute;opacity:0;inset:0;margin:0;cursor:pointer}.rf-pick label:has(:focus-visible){outline:2px solid var(--accent)}
.rf .rf-said{font-size:16px}.rf .rf-steps{margin:16px 0 0;display:grid;gap:0}.rf-steps li{display:grid;grid-template-columns:5.2em minmax(0,15em) minmax(0,1fr);gap:16px;align-items:center;padding:10px 0;border-top:1px solid var(--line)}.rf-steps li>b{font-size:20px;font-variant-numeric:tabular-nums}.rf-steps li>span>small{display:block}.rf-crowd{display:flex;flex-wrap:wrap;gap:4px;align-items:center}.rf-crowd .rf-face{margin:0;width:26px;height:26px}
.rf .rf-out{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(280px,1fr))}.rf-out li{display:flex;gap:10px}.rf-out .rf-face{width:30px;height:30px;margin:0}
.rf-words{width:100%;border-collapse:collapse}.rf-words th,.rf-words td{text-align:left;padding:8px 12px 8px 0;border-bottom:1px solid var(--line);vertical-align:top;font-weight:400}.rf-words th{font-size:12.5px;color:var(--muted)}.rf .rf-signs{display:grid;gap:10px}.rf-signs li{display:flex;gap:11px}.rf-signs .rf-mark{margin-top:5px}.rf-signs small{display:block;overflow-wrap:anywhere}.rf-two blockquote{margin:14px 0 0;padding-left:14px;border-left:2px solid var(--line)}.rf-two blockquote small{display:block}
.rf .rf-why{font-size:13px;color:var(--muted);margin-top:10px;max-width:72ch}.rf-why b{color:var(--text);margin-right:4px}.rf .rf-why em{font-size:13px}
@media(max-width:720px){.rf-steps li{grid-template-columns:4.4em 1fr}.rf-crowd{grid-column:2}.rf-window{padding:8px}}
@media print{.rf-map{break-inside:avoid;border:0}.rf-sheet,.rf-sheet.rf-phone{max-width:none;width:auto;max-height:230mm;margin:8px 0}.rf-sheet.rf-phone{height:150mm}.rf-steps li,.rf-out li{break-inside:avoid}}
.rf-sheet .rf-pause,.rf-heat{display:none}.rf-spot.rf-pause{background:var(--bg);color:var(--text)!important;box-shadow:0 0 0 2px var(--accent)}.rf-heat{position:absolute;place-items:center;border-radius:50%;transform:translate(-50%,-50%);width:calc(30px + var(--s) * 16px);height:calc(30px + var(--s) * 16px);background:radial-gradient(circle,color-mix(in oklab,var(--bad) 60%,transparent) 0,color-mix(in oklab,var(--warn) 35%,transparent) 50%,transparent 72%);font:700 12px/1 Inter,system-ui;font-variant-numeric:tabular-nums;color:var(--text);text-shadow:0 0 3px var(--bg);z-index:2}.rf-map:has([value=heat]:checked) .rf-heat{display:grid}.rf-map:has([value=heat]:checked) .rf-spot:not(.rf-pause){display:none}.rf-map:has([value=heat]:checked) .rf-sheet .rf-pause{display:grid}`;
