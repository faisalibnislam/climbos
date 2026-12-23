// Who stands where on the hill of a test: a finished report's, one step of it, and a test that still runs. Only counting, nothing drawn.
import { completed, hostOf, is, isFriction, leaveTitle, leaveTone, scenePage, terrace, type Finding, type Run, type Setup, type Step, type Visit } from "@climbos/engine";
import { lower } from "./format";

/** The engine draws six terraces: five by the number of steps, and the top one for those who left satisfied. */
export const TERRACES = 6;
/** The most faces a hill shows. */
export const FACES = 9;
export type Ledge = { n: number; people: Visit[]; /** Short words for where or why most of them stopped. Null when nobody is there. */ label: string | null; /** On a website: the page most of them stopped on, or how many pages. */ page: string | null };

const climbers = (run: Run) => completed(run).filter((v) => v.steps.length);
const most = (people: Visit[]) => Math.max(1, ...people.map((v) => v.steps.length));
/** Whether a hill of this report would say something true: a written report, and at least two people who got somewhere. */
export const climbable = (run: Run) => Boolean(run.analysis) && climbers(run).length >= 2;

const NUMBERS = ["Nobody", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
/** A count at the start of a sentence. */
export const count = (n: number) => NUMBERS[n] ?? String(n);

// Names of places

const LONGEST = 18;
/** At most 18 characters, cut between words where there is a space to cut at. */
export function short(s: string): string {
  const t = [...s.replace(/\s+/g, " ").trim()];
  if (t.length <= LONGEST) return t.join("");
  const head = t.slice(0, LONGEST - 1).join(""), at = head.lastIndexOf(" ");
  return `${(at > 7 ? head.slice(0, at) : head).replace(/[\s,:;–-]+$/, "")}…`;
}
/** A page without its query, so the same page counts once however it was opened. An app that keeps its pages after the # keeps them. */
export function pageKey(url: string): string {
  try { const u = new URL(url); return `${u.host.replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "") || "/"}${/^#!?\//.test(u.hash) ? u.hash : ""}`; } catch { return url; }
}
const tested = (url: string) => { try { return hostOf(url); } catch { return ""; } };
/** What to call a page in a few characters: climbOS's own name for a made-up page, or the website's title or path without its brand. */
export function pageName(run: Pick<Run, "setup" | "site">, s: Pick<Step, "url" | "pageTitle">): string {
  const scene = scenePage(run.setup, s.url);
  if (scene) return short(scene);
  let u: URL;
  try { u = new URL(s.url); } catch { return short(s.pageTitle || s.url); }
  const bare = (h: string) => h.replace(/^www\./, ""), home = tested(run.setup.url);
  if (u.pathname === "/" && !/^#!?\//.test(u.hash)) return bare(u.host) === home ? "Home page" : short(bare(u.host));
  const brands = [run.site?.name, home, home.split(".")[0]].flatMap((x) => (x ? [x.toLowerCase()] : []));
  const part = s.pageTitle.split(/\s+[|·•–—-]\s+|\s*[|]\s*|:\s+/).map((x) => x.trim()).find((x) => x && !brands.includes(x.toLowerCase()));
  if (part && [...part].length <= LONGEST) return part;
  let last = u.pathname.split("/").filter(Boolean).at(-1) ?? "";
  try { last = decodeURIComponent(last); } catch { /* the address as it is */ }
  const words = last.replace(/\.\w{2,5}$/, "").replace(/[-_+]+/g, " ").trim();
  // A number or a code in the address says less than the start of the title.
  return words && [...words].length <= LONGEST && /^[\p{L} ]+$/u.test(words) ? words.charAt(0).toUpperCase() + words.slice(1) : short(part || words || s.pageTitle || u.pathname);
}
const top = <T,>(all: T[]): [T, number] => { const n = new Map<T, number>(); for (const x of all) n.set(x, (n.get(x) ?? 0) + 1); return [...n].sort((a, b) => b[1] - a[1])[0]!; };
/** The reasons people left, most common first. */
export function reasons(setup: Setup, people: Visit[]): { why: string; n: number }[] {
  const n = new Map<string, number>();
  for (const v of people) { const w = leaveTitle(setup, v.leaveReason); n.set(w, (n.get(w) ?? 0) + 1); }
  return [...n].map(([why, x]) => ({ why, n: x })).sort((a, b) => b.n - a.n);
}
/** What a terrace is called. On a website it is the page most of them stopped on; when no page holds most of them, it says how many pages there were. */
function labelOf(run: Run, n: number, people: Visit[]): string | null {
  if (!people.length) return null;
  if (!run.setup.subject && n < TERRACES - 1) {
    const pages = people.map((v) => pageKey(v.steps.at(-1)!.url)), [page, times] = top(pages);
    if (times * 2 <= people.length) return `${new Set(pages).size} pages`;
    return pageName(run, people[pages.indexOf(page)]!.steps.at(-1)!);
  }
  const all = reasons(run.setup, people);
  return `${all[0]!.why}${all.length > 1 ? ` +${people.length - all[0]!.n}` : ""}`;
}
/** "After 1 step", "After 2–3 steps" */
export function tookWords(people: Visit[]): string {
  const n = people.map((v) => v.steps.length), a = Math.min(...n), b = Math.max(...n);
  return a === b ? `After ${a} ${a === 1 ? "step" : "steps"}` : `After ${a}–${b} steps`;
}
/** All six terraces from the lowest, each with the people who got that far. */
export function ledges(run: Run): Ledge[] {
  const all = climbers(run), far = most(all);
  const out = Array.from({ length: TERRACES }, (_, n): Ledge => { const people = all.filter((v) => terrace(v, far) === n), label = labelOf(run, n, people); return { n, people, label, page: run.setup.subject || n === TERRACES - 1 ? null : label }; });
  // A page names a step only when it is that step's alone. When two steps would share a name, or one has several pages, they all say how many steps people took.
  const pages = out.flatMap((l) => (l.page ? [l.page] : []));
  if (new Set(pages).size === pages.length && !pages.some((p) => /^\d+ pages$/.test(p))) return out;
  return out.map((l) => (l.page ? { ...l, label: tookWords(l.people) } : l));
}

/** Which faces each terrace shows: at most `cap` places, with the last one a "+4" when more are there, and at most nine faces in all. */
export function faces(groups: Visit[][], cap: (n: number) => number = () => 3): { shown: Visit[]; more: number }[] {
  const at = (less: number) => groups.map((g, n) => { const c = Math.max(1, cap(n) - less), k = g.length <= c ? g.length : Math.max(1, c - 1); return { shown: g.slice(0, k), more: g.length - k }; });
  for (let less = 0; ; less++) { const f = at(less); if (less > 9 || f.reduce((n, x) => n + x.shown.length, 0) <= FACES) return f; }
}

// What a person said and why they left

export const lastWords = (v: Visit): string => { for (let n = v.steps.length - 1; n >= 0; n--) if (v.steps[n]!.act.comment.trim()) return v.steps[n]!.act.comment.trim(); return ""; };
export const happy = (v: Visit) => leaveTone(v.leaveReason) === "good";
/** "left: too expensive", for a name to stand before. */
export const leftWords = (setup: Setup, v: Visit) => (v.leaveReason === "satisfied" ? "left satisfied" : `left: ${lower(leaveTitle(setup, v.leaveReason))}`);
/** Who the report opens with: the first who left over a problem, then anyone who left unhappy. */
export const firstPick = (people: Visit[]): Visit | undefined => people.find((v) => isFriction(v.leaveReason)) ?? people.find((v) => leaveTone(v.leaveReason) === "bad") ?? people.find((v) => !happy(v)) ?? people[0];
/** "Three stopped here. Two left over a problem" */
export function stepTitle(n: number, people: Visit[]): string {
  const stuck = people.filter((v) => isFriction(v.leaveReason)).length, all = people.length;
  if (!all) return "Nobody stopped here";
  if (n === TERRACES - 1) return people.every((v) => v.leaveReason === "satisfied") ? `${count(all)} left satisfied` : `${count(all)} got what they came for`;
  return `${count(all)} stopped here${stuck ? `. ${stuck === all ? (all === 1 ? "They" : all === 2 ? "Both" : "All") : count(stuck)} left over a problem` : ""}`;
}
/** The problems of one terrace, what its own people met first: those whose evidence comes from its people, or from the pages they stopped on. */
export function findingsAt(run: Run, people: Visit[]): Finding[] {
  const who = new Set(people.map((v) => v.id)), pages = new Set(people.map((v) => pageKey(v.steps.at(-1)!.url)));
  const met = (f: Finding) => f.evidence.some((e) => who.has(e.visitor));
  return (run.analysis?.findings ?? []).filter((f) => f.evidence.some((e) => who.has(e.visitor) || pages.has(pageKey(run.visits.find((v) => v.id === e.visitor)?.steps[e.step]?.url ?? "")))).sort((a, b) => Number(met(b)) - Number(met(a)));
}

// Since last time

type Listed = { uuid: string; status: string; date: number; kind: string; subject: string | null; title: string | null; audienceSet: string | null; condition: string | null; visitors: number };
/** The test before this one that could have had the same people. Whether it did is known once it is read. */
export function testBefore(tests: Listed[], now: { uuid: string; date: number; kind: string; subject: string | null; title: string | null; visitors: number; audience: { set: string } | null }): string | null {
  return tests.filter((t) => t.uuid !== now.uuid && t.status === "finished" && t.date < now.date && t.kind === now.kind && t.subject === now.subject && (!now.subject || t.title === now.title) && !t.condition && t.audienceSet === (now.audience?.set ?? null) && t.visitors === now.visitors).sort((a, b) => b.date - a.date)[0]?.uuid ?? null;
}
export type Move = { visit: Visit; before: Visit; from: number; to: number };
export type Since = { moves: Move[]; further: number; sooner: number; both: number };
/** How far each person got last time, on this hill's own scale. Null when it wasn't the same people doing the same thing. */
export function movedSince(before: Run, after: Run): Since | null {
  const ids = (r: Run) => [...new Set(r.visits.map((v) => v.persona.id))].sort().join("\n"), a = before.setup, b = after.setup;
  if (!after.visits.length || ids(before) !== ids(after) || a.mode !== b.mode || a.task !== b.task || a.signedIn !== b.signedIn || a.condition || b.condition || a.subject?.type !== b.subject?.type) return null;
  const now = climbers(after), far = most(now), then = new Map(climbers(before).map((v) => [v.persona.id, v]));
  const both = now.flatMap((visit): Move[] => { const old = then.get(visit.persona.id); return old ? [{ visit, before: old, from: terrace(old, far), to: terrace(visit, far) }] : []; });
  if (!both.length) return null;
  const moves = both.filter((m) => m.from !== m.to), further = moves.filter((m) => m.to > m.from).length;
  return { moves, further, sooner: moves.length - further, both: both.length };
}
/** "2 people got further than last time, and 1 stopped sooner." */
export function sinceWords(s: Since, one = "person", many = "people"): string {
  const n = (x: number) => `${x} ${x === 1 ? one : many}`;
  if (!s.moves.length) return "Everyone got about as far as last time.";
  return s.further ? `${n(s.further)} got further than last time${s.sooner ? `, and ${s.sooner} stopped sooner` : ""}.` : `${n(s.sooner)} stopped sooner than last time.`;
}

// While it runs

/** How high someone stands after this many steps. It never goes down while they go on, whatever the others do. */
export const rung = (steps: number) => (steps < 1 ? 0 : steps < 3 ? 1 : steps < 5 ? 2 : steps < 8 ? 3 : steps < 12 ? 4 : 5);
/** Everyone in a running test by their steps so far. Those still there come first, so a crowded terrace shows them. */
export function climbing(visits: Visit[]): Visit[][] {
  const order = (v: Visit) => (is(v.status, "browsing") ? 0 : is(v.status, "interview") ? 1 : is(v.status, "waiting") ? 2 : 3);
  return Array.from({ length: TERRACES }, (_, n) => visits.filter((v) => rung(v.steps.length) === n).sort((a, b) => order(a) - order(b)));
}
/** Whose latest words stand beside them: at most three people who are still there, each on a terrace of their own so nothing overlaps. */
export function speakers(shown: Visit[][], most = 3): Visit[] {
  return shown.flatMap((g) => g.filter((v) => is(v.status, "browsing") && v.steps.at(-1)?.act.comment.trim()).slice(0, 1)).sort((a, b) => b.steps.length - a.steps.length).slice(0, most);
}
