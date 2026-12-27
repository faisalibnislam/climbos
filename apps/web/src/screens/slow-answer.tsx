"use client";
// One line on a running test when nothing new has come for a while: what is being waited for, and that nothing is lost. It goes by itself with the next answer.
// The page sees only what was saved, so it goes by that: an AI service that is busy or down looks the same as one that takes its time, and both go on by themselves.
import { useEffect, useState } from "react";
import { is, kindOf, type Run } from "@climbos/engine";
import { wordsOf } from "@/lib/test-types";
import { Icon } from "@/ui/kit";
import { onNow } from "./live-hill";

/** How long nothing may happen before it is said. */
export const QUIET = 20_000;
/** Everything that changes while a test goes on. Another beat of whoever plays it isn't among it. */
const newest = (run: Run, stage: string | null) => [stage, run.site ? 1 : 0, ...[...run.visits, ...(run.confirm?.visits ?? [])].map((v) => `${Object.keys(v.status)[0]}${v.steps.length}`)].join();
/** Who hasn't answered, in plain words. The one who plays visitors on a website waits for its pages too. */
export function waitedFor(run: Run, stage: string | null): string {
  const kind = kindOf(run.setup), { many } = wordsOf(run.setup), site = kind.type === "website" || kind.live?.(run.setup.subject!) === true;
  if (/^(?:Listening|Watching)/.test(stage ?? "")) return `the AI that ${stage!.startsWith("Watching it") ? "watches" : "listens to"} it`;
  if (!run.site) return site ? "the website, or the AI that reads it," : "the AI that gets the test ready";
  return onNow(run).some((v) => is(v.status, "browsing") || is(v.status, "waiting") || is(v.status, "interview")) ? `${site ? "the website, or " : ""}the AI that plays the ${many}${site ? "," : ""}` : "the AI that writes the report";
}
/** Null until nothing has come for `QUIET`, and whenever something does. `on` is false while the test stands still for a reason that is said elsewhere. */
export function useSlow(run: Run, stage: string | null, on: boolean): string | null {
  const now = newest(run, stage), [quiet, setQuiet] = useState<string | null>(null);
  useEffect(() => { if (!on) return; const t = setTimeout(() => setQuiet(now), QUIET); return () => clearTimeout(t); }, [now, on]);
  return on && quiet === now ? `Waiting for ${waitedFor(run, stage)} to answer. This can take a few minutes. Nothing is lost, and the test goes on by itself.` : null;
}
export const SlowAnswer = ({ text }: { text: string | null }) => <div role="status">{text && <p className="flex items-start gap-2 text-fg-2"><Icon name="clock" size={13} className="mt-1 shrink-0" />{text}</p>}</div>;
