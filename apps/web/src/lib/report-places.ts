// Where the app shows each part of a finished report: its tabs, where older addresses and comments lead, and which tab holds a quote.
import { completed, reportPieces, scorecard, type PiecePlace, type Run } from "@climbos/engine";
import { reportTabs, type Tab } from "./test-types";

export type Pieces = ReturnType<typeof reportPieces>;
/** What of the People tab an address asks for. */
export type Show = "groups" | null;
const PLACE: Record<PiecePlace, Tab> = { summary: "overview", problems: "findings", people: "visitors", pages: "pages", grade: "grade" };

/** The tabs of this report: the kind's own, without those that would be empty, with how many problems and people there are. */
export function tabsOf(run: Run, pieces: Pieces): { id: Tab; title: string; count?: number }[] {
  const graded = scorecard(run) !== null, checked = (run.audit?.checks.length ?? 0) > 0;
  return reportTabs(run.setup).filter((t) => (t.id === "pages" ? pieces.pages !== "" : t.id === "grade" ? graded || checked || pieces.grade !== "" : true)).map((t) => (
    t.id === "findings" ? { ...t, count: run.analysis?.findings.length ?? 0 } : t.id === "visitors" ? { ...t, count: completed(run).length } : t.id === "grade" && !graded ? { ...t, title: pieces.grade ? "Ratings" : "Checks" } : t));
}
/** The tab an address, the Mac app's menu or a comment asks for. Groups and the checks had tabs of their own before 2026-12-28. */
export function tabAsked(asked: string | null | undefined, tabs: { id: Tab }[]): { tab: Tab; show: Show } {
  const tab = asked === "groups" ? "visitors" : asked === "technical" ? "grade" : asked;
  const found = tabs.find((t) => t.id === tab)?.id;
  return { tab: found ?? "overview", show: asked === "groups" && found ? "groups" : null };
}
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };
const plain = (html: string) => html.replace(/<style>.*?<\/style>/gs, "").replace(/<[^>]+>/g, " ").replace(/&(amp|lt|gt|quot|#39);/g, (_, x: string) => ENTITIES[x]!);
const flat = (s: string) => s.replace(/\s+/g, "");
/** The tab that holds the words someone commented on. A comment from when they stood in another tab still leads to them. */
export function quoteTab(quote: string | undefined, asked: string | undefined, run: Run, pieces: Pieces, tabs: { id: Tab }[]): Tab {
  const { tab } = tabAsked(asked, tabs), a = run.analysis, q = flat(quote ?? "");
  if (!q) return tab;
  const own: Partial<Record<Tab, string>> = a ? { overview: [a.headline, a.summary, ...a.strengths.flatMap((s) => [s.title, s.detail]), ...a.checkWithPeople].join(" "), findings: [...a.findings, ...(a.unsure ?? [])].flatMap((f) => [f.title, f.detail, f.recommendation]).join(" "), visitors: a.groupNotes.join(" ") } : {};
  const has = (t: Tab) => flat(`${own[t] ?? ""} ${(Object.keys(PLACE) as PiecePlace[]).filter((p) => PLACE[p] === t).map((p) => plain(pieces[p])).join(" ")}`).includes(q);
  return has(tab) ? tab : tabs.find((t) => has(t.id))?.id ?? tab;
}
/** The tab a chart's section stands in, for a link from another tab. */
export const sectionTab = (id: string, pieces: Pieces): Tab | null => { const at = (Object.keys(PLACE) as PiecePlace[]).find((p) => pieces[p].includes(`<section id="${id}"`)); return at ? PLACE[at] : null; };
