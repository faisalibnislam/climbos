"use client";
// "Was this useful?" on a finding: two thumbs. Pressing the same one again takes the vote back.
import { useState } from "react";
import { call, refresh, Problem, useData } from "@/lib/call";
import { cx, IconButton } from "@/ui/kit";
import { useApp } from "./app";

/** The vote after a thumb is pressed: the same thumb again clears it. */
export const nextVote = (current: boolean | undefined, pressed: boolean): boolean | null => (current === pressed ? null : pressed);

export function UsefulVote({ uuid, finding }: { uuid: string; finding: string }) {
  const { team } = useApp(), { data } = useData("votes.mine", { team, uuid }), [mine, setMine] = useState<{ value: boolean | null } | null>(null), [error, setError] = useState<string | null>(null);
  const current = mine ? mine.value ?? undefined : data?.[finding];
  const press = async (pressed: boolean) => {
    const next = nextVote(current, pressed), before = mine;
    setMine({ value: next }); setError(null);
    try { await call("votes.set", { team, uuid, finding, useful: next }); refresh("votes.mine"); } catch (e) {
      setMine(before);
      setError(e instanceof Problem ? e.message : "Your vote wasn’t saved. Try again.");
    }
  };
  return (
    <span className="inline-flex items-center gap-1" role="group" aria-label="Was this useful?">
      <IconButton name="thumbs-up" kind="ghost" title="Useful" aria-pressed={current === true} onClick={() => void press(true)} className={cx(current === true && "text-sage")} />
      <IconButton name="thumbs-down" kind="ghost" title="Not useful" aria-pressed={current === false} onClick={() => void press(false)} className={cx(current === false && "text-sage")} />
      {error && <span role="alert" className="text-meta text-red">{error}</span>}
    </span>
  );
}
