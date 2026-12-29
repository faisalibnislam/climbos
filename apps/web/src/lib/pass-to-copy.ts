// Hands a point of the marketing critics to Copy desk, which writes the new words. What it needs waits in this window until its New page takes it.
import { deskOf, type TextForm } from "@climbos/engine";

export type ForCopy = { /** The text to work on, or the address of the page it stands on. */ text?: string; url?: string; form: TextForm; /** The words the point is about, when it quotes some. */ quote?: string; /** What the new words should achieve. */ goal: string; /** The project's key. */ project: string | null };
const KEY = "climbos.copy.passed";
/** Keeps it for the New page of Copy desk and gives that page's address. */
export function passToCopy(team: string, what: ForCopy): string {
  try { sessionStorage.setItem(KEY, JSON.stringify({ team, ...what })); } catch { /* A full or closed store: then the page opens empty. */ }
  return `${deskOf("copy").home}/new`;
}
/** What was handed over for this team, once. */
export function takePassed(team: string): ForCopy | null {
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as (ForCopy & { team: string }) | null;
    if (kept?.team !== team) return null;
    sessionStorage.removeItem(KEY);
    const { team: _, ...what } = kept;
    return what;
  } catch { return null; }
}
