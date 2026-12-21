import { SEEN, seenNote, type Finding, type Run } from "@climbos/engine";
import { Icon, Tag, Tip } from "@/ui/kit";

/** Whether a second group of 3 ran into a finding too. The reason shows on hover and is read out by screen readers. */
export function SeenTag({ seen }: { seen: 1 | 2 }) {
  const { text, why } = SEEN[seen];
  return <Tip text={why}><span className="inline-flex shrink-0"><Tag text={text} tone={seen === 2 ? "green" : "gray"} /><span className="sr-only">: {why}</span></span></Tip>;
}
/** The tag of one finding, only on a test that had a second group. */
export const SeenFor = ({ run, finding }: { run: Run; finding: Finding }) => (run.confirm && finding.seen ? <SeenTag seen={finding.seen} /> : null);

/** How many findings the second group saw too, at the top of the overview. A quick check says it in its own overview. */
export function SeenNote({ run }: { run: Run }) {
  const note = run.setup.quick ? null : seenNote(run);
  return note && <p className="mb-6 flex items-start gap-2.5 text-fg-2"><Icon name="users" size={14} className="mt-0.5 shrink-0 text-fg-3" />{note}</p>;
}
