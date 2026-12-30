// The tools of climbOS. Each is a product of its own, with its own pages, history and main button; the team, credits, settings and search are shared.
// Another tool is another entry here, with pages under an address of its own.
import { deskOf, DESK, type WorkTool } from "@climbos/engine/desk-parts";
import type { IconName } from "@/ui/kit";
import { DESK_WORDS } from "./desk-words";

export type ToolId = "visitors" | "critics" | "council" | WorkTool;
export type Tool = { id: ToolId; name: string; /** What it does, in a line. */ note: string; icon: IconName; home: string; start: { title: string; href: string }; /** Its rows in the sidebar, Home first. */ rows: { href: string; icon: IconName; title: string }[] };
/** A desk tool has the same places as every other. Its words stand in desk-words.ts, and whether it is there at all in the engine's desk-parts.ts (`ready`). */
const desk = (id: WorkTool): Tool => { const { title, home } = deskOf(id), w = DESK_WORDS[id]; return { id, name: title, note: w.note, icon: w.icon, home, start: { title: w.start, href: `${home}/new` }, rows: [{ href: home, icon: "inbox", title: "Home" }, { href: `${home}/results`, icon: "file-lines", title: "Results" }] }; };
export const TOOLS: readonly Tool[] = [
  { id: "visitors", name: "Visitor tests", note: "Simulated people try your work", icon: "users", home: "/app", start: { title: "New test", href: "/app/new" }, rows: [
    { href: "/app", icon: "inbox", title: "Home" }, { href: "/app/problems", icon: "circle-exclamation", title: "Problems" }, { href: "/app/visitors", icon: "users", title: "People" }, { href: "/app/schedules", icon: "calendar-clock", title: "Schedules" },
  ] },
  { id: "critics", name: "Marketing critics", note: "Specialists review your marketing", icon: "bullhorn", home: "/app/critics", start: { title: "New review", href: "/app/critics/new" }, rows: [
    { href: "/app/critics", icon: "inbox", title: "Home" }, { href: "/app/critics/reviews", icon: "file-lines", title: "Reviews" }, { href: "/app/critics/who", icon: "users", title: "Critics" },
  ] },
  { id: "council", name: "Design council", note: "Simulated designers review your design", icon: "pen-ruler", home: "/app/council", start: { title: "New review", href: "/app/council/new" }, rows: [
    { href: "/app/council", icon: "inbox", title: "Home" }, { href: "/app/council/reviews", icon: "file-lines", title: "Reviews" }, { href: "/app/council/who", icon: "users", title: "Council" },
  ] },
  ...DESK.filter((d) => d.ready).map((d) => desk(d.id)),
];
export const toolOf = (id: ToolId): Tool => TOOLS.find((t) => t.id === id)!;
export const homeOf = (id: ToolId) => toolOf(id).home;
/** What a team has: visitor tests, and what is open to it besides. */
export const toolsOf = (open: readonly string[] | undefined): Tool[] => TOOLS.filter((t) => t.id === "visitors" || open?.includes(t.id));

const under = (path: string, place: string) => path === place || path.startsWith(`${place}/`);
/** Pages that every tool shares. */
const SHARED = ["/app/settings", "/app/search", "/app/admin"];
/** Whose page this is, or null for one that every tool shares. */
export function toolAt(address: string): ToolId | null {
  const path = address.split(/[?#]/)[0]!;
  if (!under(path, "/app") || SHARED.some((s) => under(path, s))) return null;
  return TOOLS.find((t) => t.id !== "visitors" && under(path, t.home))?.id ?? "visitors";
}
const key = (id: ToolId, team: string) => `climbos.tool.${id}.${team}`, last = (team: string) => `climbos.tool.${team}`;
const store = (): Storage | null => { try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; } };
/** Keeps where somebody was in a tool, for the next switch. A form is never come back to: what was typed there may be gone. */
export function remember(address: string, team: string, at = store()) {
  const id = toolAt(address);
  if (!id || !at) return;
  try { at.setItem(last(team), id); if (!under(address.split(/[?#]/)[0]!, toolOf(id).start.href)) at.setItem(key(id, team), address); } catch { /* A full or closed store: then the home page opens. */ }
}
const read = (at: Storage | null, k: string) => { try { return at?.getItem(k) ?? null; } catch { return null; } };
/** Where a switch to this tool leads. */
export function opens(id: ToolId, team: string, at = store()): string { const was = read(at, key(id, team)); return was && toolAt(was) === id ? was : homeOf(id); }
/** The tool the sidebar shows: the page's own, or on a shared page the one used last. */
export function place(address: string, team: string, at = store()): ToolId { const was = read(at, last(team)); return toolAt(address) ?? TOOLS.find((t) => t.id === was)?.id ?? "visitors"; }
/** Tools somebody means with these words. */
export function findTools(words: string, all: readonly Tool[]): Tool[] { const q = words.trim().toLowerCase(); return q.length < 3 ? [] : all.filter((t) => `${t.name} ${t.id} ${t.note}`.toLowerCase().includes(q)); }
