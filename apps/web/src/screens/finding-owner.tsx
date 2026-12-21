"use client";
// Who is fixing a problem and by when. Members and above set it; everyone sees it. The new owner hears about it on the bell.
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { day } from "@/lib/format";
import { Avatar } from "@/ui/avatar";
import { Button, cx, Menu, Notice } from "@/ui/kit";
import { spends, useApp } from "./app";

type Problem = Answer<"problems.list">[number];
const DAY = 86_400_000;
/** The end of the day this many days from today, in this person's time zone. */
export function endOfDay(days: number, from = new Date()) {
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + days, 23, 59, 0, 0);
  return d.getTime();
}
const DATES: [string, number][] = [["Today", 0], ["Tomorrow", 1], ["In 3 days", 3], ["In a week", 7], ["In 2 weeks", 14], ["In a month", 30]];
export const overdue = (p: Pick<Problem, "due" | "state">, now = Date.now()) => p.state === "open" && p.due !== null && p.due < now;
/** "Due 28 Dec", or "Overdue since 28 Dec". */
export const dueText = (p: Pick<Problem, "due" | "state">) => (p.due === null ? "" : overdue(p) ? `Overdue since ${day(p.due)}` : `Due ${day(p.due)}`);

/** The owner and the due date, as a line with menus for people who may change them. */
export function Owner({ p, compact }: { p: Problem; compact?: boolean }) {
  const { team, role } = useApp(), { data: t } = useData("teams.get", { team }), { busy, error, act } = useAct(), can = spends(role);
  const owner = t?.people.find((x) => x.id === p.owner), late = overdue(p);
  const set = (change: { owner?: string | null; due?: number | null }) => act(async () => { await call("problems.assign", { team, key: p.key, ...change }); refresh("problems.list"); });
  if (!can && !owner && p.due === null) return null;
  const who = owner ? <><Avatar name={owner.name || owner.email} picture={owner.picture} size="xs" /><span className="truncate">{owner.you ? "You" : owner.name || owner.email}</span></> : <span>No owner</span>;
  const when = p.due !== null ? <span className={cx("tabular-nums", late && "font-medium text-amber")}>{dueText(p)}</span> : <span>No due date</span>;
  return (
    <div className={cx("flex flex-wrap items-center gap-2 text-meta", !compact && "pt-0.5")}>
      {can ? <>
        <Menu align="start" trigger={<Button size="small" kind="ghost" disabled={busy || !t} className="-ml-1.5 max-w-60 gap-1.5">{who}</Button>} items={[
          ...(t?.people ?? []).map((x) => ({ title: x.you ? `${x.name || x.email} (you)` : x.name || x.email, on: x.id === p.owner, onClick: () => void set({ owner: x.id }) })),
          ...(p.owner ? [null, { title: "Nobody", onClick: () => void set({ owner: null }) }] : []),
        ]} />
        <Menu align="start" trigger={<Button size="small" kind="ghost" icon="calendar-clock" disabled={busy}>{when}</Button>} items={[
          ...DATES.map(([title, days]) => ({ title, on: p.due !== null && Math.abs(p.due - endOfDay(days)) < DAY / 2, onClick: () => void set({ due: endOfDay(days) }) })),
          ...(p.due !== null ? [null, { title: "No due date", onClick: () => void set({ due: null }) }] : []),
        ]} />
      </> : <><span className="flex items-center gap-1.5 text-fg-2">{who}</span>{p.due !== null && <span className="text-fg-2">· {when}</span>}</>}
      {error && <Notice text={error} />}
    </div>
  );
}
