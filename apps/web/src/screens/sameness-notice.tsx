import { sameness, type Run } from "@climbos/engine";
import { wordsOf } from "@/lib/test-types";
import { Notice } from "@/ui/kit";

/** On the Overview, when the simulated people agreed more than real people do. */
export function SamenessNotice({ run }: { run: Run }) {
  const s = sameness(run);
  if (!s?.flagged) return null;
  return <div className="mb-3"><Notice tone="amber" text={`These ${wordsOf(run.setup).many} agreed more than real people usually do. Treat the findings as a first look and test again with a broader audience.`} /><p className="mt-1.5 px-1 text-meta text-fg-3">{s.why}</p></div>;
}
