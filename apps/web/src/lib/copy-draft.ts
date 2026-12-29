// What the form of Copy desk holds, and the way there for another part of climbOS that has a text to improve. No React here, so that a page can offer it without loading the form.
import { cutUnits, MOST_GOAL, MOST_TONE, type CopyForm } from "@climbos/engine";
import { deskDraft } from "./desk-draft";

export type CopyDraft = { from: "text" | "page"; form: CopyForm; text: string; url: string; /** What it should achieve. */ goal: string; tone: string; /** Whether the project’s business brief is read. */ brief: boolean; /** A project's key or a new name. */ project: string | null };
export const blankCopy = (): CopyDraft => ({ from: "text", form: "email", text: "", url: "", goal: "", tone: "", brief: true, project: null });
export const copyDraft = deskDraft(blankCopy);

/** Something to improve: a text or the address of a page, and what it should achieve, such as what a critic said to do. */
export type ToCopy = { text?: string; url?: string; form?: CopyForm; /** The words it is about, when it quotes some. */ quote?: string; goal: string; tone?: string; /** For a text: a project's key. A page belongs to its website. */ project?: string | null };
/** Fills in the form of Copy desk and gives the address to open. Nothing starts by itself: `router.push(passToCopy(team, { text, form: "email", goal: point.do, project: host }))`. */
export function passToCopy(team: string, p: ToCopy): string {
  const goal = `${p.quote?.trim() ? `About “${p.quote.trim()}”: ` : ""}${p.goal.trim()}`;
  copyDraft.team = team;
  copyDraft.now = { ...blankCopy(), from: p.url ? "page" : "text", url: p.url ?? "", text: p.url ? "" : p.text ?? "", form: p.form ?? (p.url ? "page" : "other"), goal: cutUnits(goal, MOST_GOAL).trim(), tone: cutUnits(p.tone?.trim() ?? "", MOST_TONE), project: p.project ?? null };
  return "/app/copy/new";
}
