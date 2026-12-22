// One question to every visitor of a test who finished. Each answers from the record of their own visit, as when asked
// alone, a few at a time. All the calls go through one Brain, so Spending shows them as one line.
import { cut } from "@climbos/cloud/cut";
import { askVisitor, isComplete, type AskedBefore, type Brain, type Run } from "@climbos/engine";

/** Most visitors asked at once. */
export const AT_ONCE = 6;
/** Most questions to the whole group per report. */
export const MOST_ROUNDS = 20;
export type Answered = { visit: string; answer: string } | { visit: string; error: string };

/** Asks everyone who finished, in their visit order. A failed answer is kept as an error; the rest still count. */
export async function askEveryone(brain: Brain, model: string, run: Run, before: { visit: string; question: string; answer: string }[], question: string, signal: AbortSignal): Promise<Answered[]> {
  const visits = run.visits.filter(isComplete), out: Answered[] = new Array(visits.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, visits.length) }, async () => {
    for (let n = next++; n < visits.length; n = next++) {
      const v = visits[n]!, asked: AskedBefore[] = before.filter((q) => q.visit === v.id).map((q) => ({ question: q.question, answer: q.answer }));
      if (signal.aborted) { out[n] = { visit: v.id, error: "Stopped." }; continue; }
      try { out[n] = { visit: v.id, answer: await askVisitor(brain, model, run, v, asked, question, signal) }; }
      catch (e) { out[n] = { visit: v.id, error: e instanceof Error ? e.message : "No answer." }; }
    }
  }));
  return out;
}
/** "Asked 12 visitors: What almost made you leave?", short enough for one line of Spending. */
export const askLabel = (count: number, question: string) => {
  const q = question.replace(/\s+/g, " ").trim();
  return `Asked ${count === 1 ? "1 visitor" : `${count} visitors`}: ${q.length > 80 ? `${cut(q, 79)}…` : q}`;
};
