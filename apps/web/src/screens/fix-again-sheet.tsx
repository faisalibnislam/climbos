"use client";
// The dialog every "Fix and test again" shares: climbOS writes the options as soon as it opens, the person edits them, then the original
// and the options start as one comparison. What an option is, and how it looks, comes from the kind of test.
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { DOLLAR } from "@climbos/cloud/money";
import { Problem, useAct } from "@/lib/call";
import { money } from "@/lib/format";
import { Button, Notice, Sheet } from "@/ui/kit";
import { useApp } from "./app";

export const LETTERS = ["A", "B"], SIDES = ["", "", "two", "three"];
export const usd = (dollars: number) => money(Math.round(dollars * DOLLAR));
/** How long the sheet waits for the comparison's page before Cancel can be pressed again. */
export const STUCK_AFTER = 10_000;

/** Options written this session, with the person's edits, per test and finding: opening the sheet again doesn't ask Claude and spend again. */
export function keeper<G, D>() {
  const kept = new Map<string, { got: G; drafts: D[] }>(), key = (team: unknown, uuid: string, finding: string) => `${String(team)} ${uuid} ${finding}`;
  return {
    get: (team: unknown, uuid: string, finding: string) => kept.get(key(team, uuid, finding)),
    set: (team: unknown, uuid: string, finding: string, w: { got: G; drafts: D[] }) => void kept.set(key(team, uuid, finding), w),
    drop: (team: unknown, uuid: string, finding: string) => void kept.delete(key(team, uuid, finding)),
  };
}
/** How often a sheet asks whether the options another press is having written are ready. */
const ASK_EVERY = 5000;
/**
 * Asks for the options. When climbOS is writing them already, for a press in another tab or by a teammate, it says so with `waiting` and asks
 * again until they are there. Those later asks only wait: they never have anything written, so they cost nothing.
 */
export async function askOrWait<G>(ask: (wait: boolean) => Promise<G>, signal: AbortSignal, waiting: () => void, every = ASK_EVERY): Promise<G> {
  for (let wait = false; ; wait = true) {
    try { return await ask(wait); } catch (e) { if (!(e instanceof Problem && e.code === "writing")) throw e; }
    waiting();
    await new Promise((go) => setTimeout(go, every));
    signal.throwIfAborted();
  }
}
type Kept<G, D> = { get: (team: unknown, uuid: string, finding: string) => { got: G; drafts: D[] } | undefined; set: (team: unknown, uuid: string, finding: string, w: { got: G; drafts: D[] }) => void };
export type Starting<D> = { team: unknown; uuid: string; finding: string; drafts: D[]; chat?: string | null };
type Shown<G, D> = { got: G | null; drafts: D[]; edit: (n: number, d: Partial<D>) => void; busy: boolean; /** Writes other options than these. */ writeMore: () => void };

export function FixAgainSheet<G extends { set: string }, D>({ uuid, finding, chat, onClose, width, kept, ask, draftsOf, sorry, ready, start, children }: {
  uuid: string; finding: string; /** The chat app that made the report, if one did. */ chat?: string | null; onClose: () => void; width: string; kept: Kept<G, D>;
  /** Has the options written. `more.fresh` is the set to write others than, and `more.wait` only waits for ones being written. */ ask: (team: ReturnType<typeof useApp>["team"], signal: AbortSignal, more: { fresh?: string; wait?: boolean }) => Promise<G>;
  draftsOf: (got: G) => D[]; /** Said when writing failed without a reason. */ sorry: string;
  /** Whether the comparison can start. */ ready: (got: G | null, drafts: D[]) => boolean; start: (w: Starting<D>, go: (to: string) => void) => Promise<void>; children: (view: Shown<G, D>) => ReactNode;
}) {
  const { team } = useApp(), router = useRouter(), had = kept.get(team, uuid, finding);
  const [got, setGot] = useState<G | null>(had?.got ?? null), [drafts, setDrafts] = useState<D[]>(had?.drafts ?? []), [failed, setFailed] = useState<string | null>(null), [started, setStarted] = useState(false), [stuck, setStuck] = useState(false), [waiting, setWaiting] = useState(false);
  const { busy, error, act } = useAct(), asked = useRef<AbortController | null>(null);
  const write = (not?: G) => {
    const stop = new AbortController();
    asked.current = stop; setFailed(null); setGot(null); setWaiting(false);
    askOrWait((wait) => ask(team, stop.signal, { ...(not ? { fresh: not.set } : {}), ...(wait ? { wait } : {}) }), stop.signal, () => { if (!stop.signal.aborted) setWaiting(true); }).then((g) => {
      if (stop.signal.aborted) return;
      setGot(g); setDrafts(draftsOf(g));
    }, (e: unknown) => {
      if (stop.signal.aborted) return;
      setFailed(e instanceof Problem ? e.message : sorry);
      // Others that couldn't be written leave the ones there were, with the person's edits.
      if (not) setGot(not);
    });
  };
  // Once per opening, even when React runs effects twice while developing: writing options costs credit.
  useEffect(() => { if (!asked.current && !had) write(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (got && !started) kept.set(team, uuid, finding, { got, drafts }); }, [kept, team, uuid, finding, got, drafts, started]);
  // A page that hasn't opened after a while leaves the person a way out; Start stays off, since the comparison has started.
  useEffect(() => { if (!started) return; const wait = setTimeout(() => setStuck(true), STUCK_AFTER); return () => clearTimeout(wait); }, [started]);
  // While the comparison starts, and after, until the page changes, the sheet stays open.
  const locked = busy || (started && !stuck), close = () => { if (locked) return; asked.current?.abort(); onClose(); }, can = ready(got, drafts);
  const go = () => { setFailed(null); return act(() => start({ team, uuid, finding, drafts, chat }, (to) => { setStarted(true); router.push(to); })); };
  return (
    <Sheet open title="Fix and test again" width={width} onClose={close} onSubmit={() => { if (can && !locked && !started) void go(); }}
      footer={<FixAgainFooter ready={can} busy={busy} started={started} stuck={stuck} failed={Boolean(failed) && !got} onCancel={close} onRetry={() => write()} />}>
      {(got || !failed) && children({ got, drafts, busy: busy || started, edit: (n, d) => setDrafts((all) => all.map((x, i) => (i === n ? { ...x, ...d } : x))), writeMore: () => { if (got && !busy && !started) write(got); } })}
      {waiting && !got && !failed && <p className="mt-3 text-meta text-fg-2">climbOS is still writing these. They show here when they’re ready.</p>}
      {(failed ?? error) && <div className="mt-4"><Notice text={(failed ?? error)!} /></div>}
      {stuck && <div className="mt-4"><Notice tone="amber" text="The comparison has started. If its page doesn’t open, find it in Tests." /></div>}
    </Sheet>
  );
}
/**
 * Cancel and Start, or Try again. `started` is a comparison already started, on its way to its page, so Start stays off;
 * `stuck` is one whose page hasn't opened after a while, so Cancel can close the sheet.
 */
export function FixAgainFooter({ ready, busy, started = false, stuck = false, failed, onCancel, onRetry }: { ready: boolean; busy: boolean; started?: boolean; stuck?: boolean; failed: boolean; onCancel: () => void; onRetry: () => void }) {
  const locked = busy || started;
  return <><Button disabled={busy || (started && !stuck)} onClick={onCancel}>Cancel</Button>{failed ? <Button kind="primary" onClick={onRetry}>Try again</Button> : <Button kind="primary" type="submit" disabled={!ready || locked}>{locked ? "Starting…" : "Start"}</Button>}</>;
}
