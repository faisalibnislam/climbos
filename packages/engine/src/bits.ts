// The small pieces every report is written with: safe text, counts, marks, pictures and the mark of a second group.
import { faceOf } from "./faces.ts";
import { isComplete, isFriction, type Finding, type Leave, type Mood, type Persona, type Run } from "./types.ts";

export const escapeHtml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const decimal = new Intl.NumberFormat("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1, roundingMode: "halfEven" } as Intl.NumberFormatOptions);
export const one = (v: number) => decimal.format(v);
/** Rounds halves away from zero, as Swift does. */
export const whole = (v: number) => String(Math.sign(v) * Math.round(Math.abs(v)) || 0);
export const plural = (n: number, word: string) => `${n} ${n === 1 ? word : /\bperson$/.test(word) ? word.replace(/person$/, "people") : `${word}s`}`;
export type Tone = "good" | "mid" | "bad";
export const toneOf = (m: Mood): Tone => (m === "delighted" || m === "interested" ? "good" : m === "neutral" ? "mid" : "bad");
export const leaveTone = (l: Leave): Tone => (l === "satisfied" || l === "task_done" ? "good" : isFriction(l) || l === "lost_trust" || l === "bored" ? "bad" : "mid");
export const gradeTone = (letter: string) => (letter === "A" || letter === "B" ? "good" : letter === "F" ? "bad" : "warn");
export const mark = (t: Tone) => `<i class="rf-mark rf-${t}"></i>`;
export const pct = (v: number) => `${Math.round(v * 100) / 100}%`;
/** A heading as an address within the page. */
export const slug = (heading: string) => heading.toLowerCase().replace(/\W+/g, "-").replace(/^-|-$/g, "");
export const block = (heading: string, note: string, body: string, cls = "") => `<section id="${slug(heading)}" class="rf-block ${cls}"><h2>${escapeHtml(heading)}</h2>${note && `<p class=rf-note>${escapeHtml(note)}</p>`}${body}</section>`;
/** Where a picture comes from: an address, or the file itself for a page that must stand alone. */
export type FaceSource = (id: string) => string | undefined;
/** Someone's picture. The name always stands next to it, so a screen reader can skip it. */
export function portrait(p: Persona, from?: FaceSource, cls = "") {
  const src = from?.(faceOf(p));
  return src ? `<img class="rf-face ${cls}" src="${escapeHtml(src)}" alt="">` : `<span class="rf-face ${cls}" aria-hidden=true>${escapeHtml(p.name.split(/\s+/).slice(0, 2).map((w) => [...w][0] ?? "").join(""))}</span>`;
}
export const badge = (f: Finding, i: number) => `<span class="rf-no rf-${f.severity}">${i + 1}</span>`;
/** How a group's shares look, beside its numbers. */
export const share = (n: number, of: number, tone: Tone) => `<span class=rf-share>${n} of ${of}<i><i class="rf-${tone}" style="width:${pct((n / Math.max(of, 1)) * 100)}"></i></i></span>`;
/** What the second group confirmed, for the top of a report. Null when the test had no second group or nothing was marked. */
export function seenNote(run: Run): string | null {
  const c = run.confirm;
  if (!c) return null;
  if (c.failed) return "The second group couldn’t be compared, so findings aren’t marked.";
  const all = run.analysis?.findings.filter((f) => f.seen) ?? [], twice = all.filter((f) => f.seen === 2).length, people = c.visits.filter(isComplete).length;
  return all.length ? `${twice} of ${all.length} ${all.length === 1 ? "finding" : "findings"} ${twice === 1 ? "was" : "were"} also hit by a second group of ${people} simulated ${people === 1 ? "person" : "people"}.` : null;
}
/** Whether a second group hit a finding too, and what that means. Both groups are played by the same AI, so they are never called independent. */
export const SEEN = {
  2: { text: "Hit by both groups", why: "A second group of 3 simulated people hit it too. The same AI plays both groups, so this is not proof from real people." },
  1: { text: "Hit by one group", why: "Only the first group hit it. Rare problems can still be real." },
} as const;
/** Whether a finding's mark from the second group can be shown: there was one, and the two groups were compared. */
export const showsSeen = (run: Run, f: Finding): f is Finding & { seen: 1 | 2 } => Boolean(run.confirm && !run.confirm.failed && f.seen);
/** Green for both groups, gray for one. Styled here rather than in the report's own CSS, so reports without a second group stay byte for byte the same. */
const seenLook = { 2: "background:color-mix(in oklab,var(--good) 16%,transparent);color:var(--good)", 1: "background:color-mix(in oklab,var(--mid) 16%,transparent);color:var(--muted)" } as const;
/** The tag after a finding's severity, with the reason on hover and for screen readers. Empty when `showsSeen` says no. */
export const seenTag = (run: Run, f: Finding) => {
  if (!showsSeen(run, f)) return "";
  const { text, why } = SEEN[f.seen];
  return `<span title="${escapeHtml(why)}" style="display:inline-block;padding:0 6px;border-radius:6px;font-size:12px;font-weight:500;line-height:18px;white-space:nowrap;${seenLook[f.seen]}">${text}<span class=rf-sr>: ${escapeHtml(why)}</span></span>`;
};
/** A table of figures, and one wide enough to scroll by itself. A panel's figures use both. */
export const tableCss = `.rf-table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}.rf-table th,.rf-table td{text-align:left;padding:9px 14px 9px 0;border-bottom:1px solid var(--line);vertical-align:top;font-weight:400}.rf-table th:first-child{width:44%}.rf-table tr:first-child th{color:var(--muted);font-size:12.5px;overflow-wrap:anywhere}.rf-table small{display:block;color:var(--muted)}.rf-table b{font-weight:500}.rf-table .rf-more b{font-weight:750}.rf-table .rf-who{display:flex;gap:10px;align-items:center}`;
export const wideCss = `.rf-wide{overflow-x:auto}.rf-many th:first-child{width:auto;min-width:11em}.rf-many td small{font-size:12px}`;
