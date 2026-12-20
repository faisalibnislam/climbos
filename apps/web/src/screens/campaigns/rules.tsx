"use client";
// The rules of a live segment, with a count that follows while they're being changed.
import { useEffect, useState } from "react";
import { call, Problem } from "@/lib/call";
import { FilterBuilder, FilterWords, ready, type AnyFilter } from "@/ui/filters";
import { Waiting } from "@/ui/kit";
import { Failed } from "@/ui/states";
import { useApp } from "../app";
import { n, settled, useColumns, useDoings } from "./data";

/** As the server takes it: without rules that aren't finished. */
export const clean = (f: AnyFilter) => settled(ready(f));
export type Counted = { people: number; may: number | null; exact: boolean };
/** Counts half a second after the last change, and drops answers that came too late. */
export function useCount(filter: AnyFilter | null) {
  const { team } = useApp(), key = filter ? JSON.stringify(clean(filter)) : "", [got, setGot] = useState<{ key: string; c: Counted | null; error: string | null }>({ key: "", c: null, error: null });
  useEffect(() => {
    if (!key) return;
    const stop = new AbortController(), timer = setTimeout(() => call("segments.count", { team, filter: JSON.parse(key) as AnyFilter }, stop.signal).then((c) => setGot({ key, c, error: null }), (e: unknown) => { if (!stop.signal.aborted) setGot({ key, c: null, error: e instanceof Problem ? e.message : "The people couldn’t be counted." }); }), 500);
    return () => { clearTimeout(timer); stop.abort(); };
  }, [team, key]);
  return { c: got.c, busy: Boolean(key) && got.key !== key, error: got.key === key ? got.error : null };
}
export function RuleBuilder({ value, onChange }: { value: AnyFilter; onChange: (f: AnyFilter) => void }) {
  const { team } = useApp(), { fields, error } = useColumns(team), doings = useDoings(team), count = useCount(value);
  if (error) return <Failed text={error.message} />;
  if (!fields.length) return <Waiting text="Loading your fields" />;
  return (
    <div className="flex flex-col gap-2"><FilterBuilder fields={fields} value={value} onChange={onChange} doings={doings} names="People" count={{ n: count.c?.people, busy: count.busy }} />
      {count.error ? <p role="alert" className="text-meta text-red">{count.error}</p> : count.c && count.c.may !== null && !count.busy && <p role="status" className="text-meta text-fg-2">{n(count.c.may)} of them agreed to email.{!count.c.exact && " This is a first count. The exact one follows after you save."}</p>}
    </div>
  );
}
export function RuleWords({ value }: { value: AnyFilter }) { const { team } = useApp(), { fields } = useColumns(team), doings = useDoings(team); return fields.length ? <FilterWords fields={fields} value={value} doings={doings} /> : null; }
