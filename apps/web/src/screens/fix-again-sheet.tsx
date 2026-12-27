"use client";
// The dialog every "Fix and test again" shares: climbOS writes the options as soon as it opens, the person edits them, then the original
// and the options start as one comparison. What an option is, and how it looks, comes from the kind of test.
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { call, Problem, useAct } from "@/lib/call";
import { useMacInfo } from "@/lib/mac";
import { macSays, type MacInfo } from "@/lib/mac-says";
import { Button, Notice, Sheet } from "@/ui/kit";
import { useApp, type TeamId } from "./app";
import { ChatJob, queueChat, RunOn, useConnected, useLocalMcpKnown } from "./chat-app";

export const LETTERS = ["A", "B"], SIDES = ["", "", "two", "three"];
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
export type Starting<D> = { team: unknown; uuid: string; finding: string; drafts: D[]; /** The chat app that made the report. */ chat?: string | null; /** The chat app that plays the comparison on this Mac, and what the Mac app plays. */ by?: string | null; mac?: MacInfo };
/** What a start is told of who plays the versions: a chat app on this Mac, or the team's credit, which a report of a chat app's has to be told. */
export const playedBy = (w: Pick<Starting<unknown>, "chat" | "by" | "mac">) => (w.by ? { chat: w.by, ...macSays(w.mac) } : { credit: Boolean(w.chat) });
type Shown<G, D> = { got: G | null; drafts: D[]; edit: (n: number, d: Partial<D>) => void; busy: boolean; /** Writes other options than these. */ writeMore: () => void; /** The chat app that does it all on the person's own plan. */ by?: string | null };

export function FixAgainSheet<G extends { set: string; options: unknown[]; limit: { low: boolean } }, D>({ uuid, finding, what, chat, onClose, width, kept, ask, draftsOf, sorry, ready, start, children }: {
  uuid: string; finding: string; /** Whose words are written anew, for a chat app. */ what: "subject" | "ad" | "social"; /** The chat app that made the report, if one did. */ chat?: string | null; onClose: () => void; width: string; kept: Kept<G, D>;
  /** Has the options written. `more.fresh` is the set to write others than, and `more.wait` only waits for ones being written. `more.job` is the chat app's job that wrote them. */ ask: (team: ReturnType<typeof useApp>["team"], signal: AbortSignal, more: { fresh?: string; wait?: boolean; job?: string }) => Promise<G>;
  draftsOf: (got: G) => D[]; /** Said when writing failed without a reason. */ sorry: string;
  /** Whether the comparison can start. */ ready: (got: G | null, drafts: D[]) => boolean; start: (w: Starting<D>, go: (to: string) => void) => Promise<void>; children: (view: Shown<G, D>) => ReactNode;
}) {
  const { team } = useApp(), router = useRouter(), had = kept.get(team, uuid, finding);
  const [got, setGot] = useState<G | null>(had?.got ?? null), [drafts, setDrafts] = useState<D[]>(had?.drafts ?? []), [failed, setFailed] = useState<string | null>(null), [started, setStarted] = useState(false), [stuck, setStuck] = useState(false), [waiting, setWaiting] = useState(false);
  const { busy, error, act } = useAct(), asked = useRef<AbortController | null>(null), mac = useMacInfo();
  // In the Mac app the chat app does it, the one that made the report or the one that is connected, until the person chooses. Nothing is written before that is known.
  const { mcp, known } = useLocalMcpKnown(), connected = useConnected(Boolean(mcp?.canStart)), [picked, setPicked] = useState<string | null | undefined>(undefined), [job, setJob] = useState<string | null>(null);
  const sure = known && (!mcp?.canStart || connected !== undefined), by = mcp?.canStart ? (picked !== undefined ? picked : (chat ?? connected?.[0] ?? null)) : null;
  const write = (not?: G, who = by, wrote?: string) => {
    const stop = new AbortController();
    asked.current = stop; setFailed(null); setGot(null); setWaiting(false);
    if (who && !wrote) return void queueChat(team, who, { kind: "rewrite", what, uuid, finding, ...(not ? { before: not.options } : {}) }).then((id) => { if (!stop.signal.aborted) setJob(id); }, (e: unknown) => { if (stop.signal.aborted) return; setFailed(e instanceof Problem ? e.message : sorry); if (not) setGot(not); });
    askOrWait((wait) => ask(team, stop.signal, wrote ? { job: wrote } : { ...(not ? { fresh: not.set } : {}), ...(wait ? { wait } : {}) }), stop.signal, () => { if (!stop.signal.aborted) setWaiting(true); }).then((g) => {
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
  useEffect(() => { if (sure && !asked.current && !had) write(); }, [sure]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (got && !started) kept.set(team, uuid, finding, { got, drafts }); }, [kept, team, uuid, finding, got, drafts, started]);
  /** Somebody else does it. What was being written is let go, and written by them when there is nothing yet. */
  const choose = (who: string | null) => {
    setPicked(who);
    if (got) return;
    asked.current?.abort(); if (job) { void call("localMcp.cancel", { team, uuid: job }).catch(() => undefined); setJob(null); }
    write(undefined, who);
  };
  // A page that hasn't opened after a while leaves the person a way out; Start stays off, since the comparison has started.
  useEffect(() => { if (!started) return; const wait = setTimeout(() => setStuck(true), STUCK_AFTER); return () => clearTimeout(wait); }, [started]);
  // While the comparison starts, and after, until the page changes, the sheet stays open.
  const locked = busy || (started && !stuck), close = () => { if (locked) return; asked.current?.abort(); if (job) void call("localMcp.cancel", { team, uuid: job }).catch(() => undefined); onClose(); }, /* A chat app spends nothing, so no limit is too low for it. */ shown = got && by ? { ...got, limit: { ...got.limit, low: false } } : got, can = ready(shown, drafts);
  const go = () => { setFailed(null); return act(() => start({ team, uuid, finding, drafts, chat, by, mac }, (to) => { setStarted(true); router.push(to); })); };
  return (
    <Sheet open title="Fix and test again" width={width} onClose={close} onSubmit={() => { if (can && !locked && !started) void go(); }}
      footer={<FixAgainFooter ready={can} busy={busy} started={started} stuck={stuck} failed={Boolean(failed) && !got} onCancel={close} onRetry={() => write()} />}>
      {mcp?.canStart && sure && <div className="mb-5 flex items-center justify-between gap-3"><span className="font-medium">Done by</span><RunOn value={by} also={chat ?? connected?.[0]} onChange={(who) => { if (!busy && !started) choose(who); }} /></div>}
      {job && !got && <ChatJob uuid={job} done={(j) => { setJob(null); if (j.status === "done") write(undefined, by, job); else setFailed(j.status === "cancelled" ? "Cancelled." : j.error ?? sorry); }} />}
      {(got || !failed) && !job && children({ got: shown, by, drafts, busy: busy || started, edit: (n, d) => setDrafts((all) => all.map((x, i) => (i === n ? { ...x, ...d } : x))), writeMore: () => { if (got && !busy && !started) write(got); } })}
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
