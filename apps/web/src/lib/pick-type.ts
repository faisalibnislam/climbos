// Choosing a type of test. On its own, since Home and Projects offer it and shouldn't load the forms of New test.
import type { SubjectType } from "@climbos/engine";
import type { Draft, DraftSubject } from "@/screens/app";
import { isIdeas } from "./idea-words";
import { usualReaders } from "./readers";

/** Who takes part once another type is chosen: whoever was picked for it before, else the people who fit it. */
function readersFor(d: Draft, type: SubjectType): Pick<Draft, "set" | "sets"> {
  return (d.type ?? "website") === type ? { set: d.set, sets: d.sets } : (d.picked?.[type] ?? { set: usualReaders(type).set, sets: [] });
}
/** The draft with another type of test. Each type keeps what was typed for it while the person looks at the others and comes back. */
export function pickType(d: Draft, type: SubjectType): Draft {
  if (type === "website") return { ...d, ...readersFor(d, type), type: "website", campaign: undefined, battling: undefined, again: undefined };
  const id = type as DraftSubject["type"], kept = d.subject && d.subject.type !== id ? { ...d.others, [d.subject.type]: d.subject } : { ...d.others };
  const subject: DraftSubject = d.subject?.type === id ? d.subject : (kept[id] ?? { type: id, title: "", text: "", files: [] });
  delete kept[id];
  // Three people are too few for the exchanges of a support test, and an AI answer test has no quick check to switch off.
  // And the counts of a quick look, an idea or a shelf need more than three.
  const whole = id === "aiAnswer" || id === "support" || isIdeas(id);
  // Only a website can be compared with another, or visited signed in.
  return { ...d, ...readersFor(d, type), campaign: undefined, battling: undefined, type, subject, again: d.type === type ? d.again : undefined, others: Object.keys(kept).length ? kept : undefined, kind: whole || d.kind === "competitor" || d.kind === "versions" ? "full" : d.kind, signedIn: false };
}
