import { SEEN, seenNote, showsSeen, type Finding, type Run } from "@climbos/engine";
import { About } from "@/lib/format";
import { Icon, Tag, Tip } from "@/ui/kit";

/** The note under New test's Confirm findings switch. `units` is what the second group costs, where 1 is 100 credits, or null while the team's prices load. */
export const confirmNote = (units: number | null) => `3 more simulated people try it, and findings both groups hit are marked. ${units === null ? "…" : `${About(units)} more.`}`;

/** Whether a second group of 3 ran into a finding too. The reason shows on hover and is read out by screen readers. */
export function SeenTag({ seen }: { seen: 1 | 2 }) {
  const { text, why } = SEEN[seen];
  return <Tip text={why}><span className="inline-flex shrink-0"><Tag text={text} tone={seen === 2 ? "green" : "gray"} /><span className="sr-only">: {why}</span></span></Tip>;
}
/** The tag of one finding, only on a test whose second group was compared with the first. */
export const SeenFor = ({ run, finding }: { run: Run; finding: Finding }) => (showsSeen(run, finding) ? <SeenTag seen={finding.seen} /> : null);

/** How many findings the second group saw too, at the top of the overview. A quick check says it in its own overview. */
export function SeenNote({ run }: { run: Run }) {
  const note = run.setup.quick ? null : seenNote(run);
  return note && <p className="mb-6 flex items-start gap-2.5 text-fg-2"><Icon name="users" size={14} className="mt-0.5 shrink-0 text-fg-3" />{note}</p>;
}
