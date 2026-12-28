"use client";
// What Admin's pages about money share: figures beside the days before, a bar for each job, and a bar for each day.
import type { ReactNode } from "react";
import { jobs } from "@climbos/engine";
import type { Answer } from "@/lib/call";
import { DOLLAR, money } from "@/lib/format";
import { cx, Tip } from "@/ui/kit";

export const cents = (n: number) => money(n * (DOLLAR / 100));
export type Figure = { name: string; now: string; note: ReactNode; tone?: "good" | "bad"; strong?: boolean };
export function Figures({ list }: { list: Figure[] }) {
  return <dl className="grid grid-cols-2 gap-3 @min-[760px]/page:grid-flow-col @min-[760px]/page:auto-cols-fr @min-[760px]/page:grid-cols-none">{list.map((f) => <div key={f.name} className={cx("min-w-0 rounded-card border bg-surface-2 p-4", f.strong ? "border-fg-3" : "border-line-2")}><dt className="truncate text-meta text-fg-2">{f.name}</dt><dd className={cx("text-figure tabular-nums @max-[420px]/page:text-[21px] @max-[420px]/page:leading-7", f.tone === "bad" ? "text-red" : f.tone === "good" ? "text-sage" : "")}>{f.now}</dd><dd className="text-meta tabular-nums text-fg-2">{f.note}</dd></div>)}</dl>;
}
/** What a job is called in Admin. */
export const jobName = (id: string) => (id === "listen" ? "Listening, at Google" : id === "other" ? "Everything else" : jobs.find((j) => j.id === id)?.title ?? id);
type Jobs = NonNullable<Answer<"admin.overview">["money"]>["jobs"];
/** What each kind of work cost, dearest first, with its share of the whole. */
export function WhereItGoes({ jobs: all }: { jobs: Jobs }) {
  const rows = Object.entries(all).filter(([, j]) => j.cost > 0).sort((a, b) => b[1].cost - a[1].cost), whole = rows.reduce((n, [, j]) => n + j.cost, 0);
  if (!rows.length) return <p className="text-fg-2">Nothing was spent in these days.</p>;
  return (
    <ul className="flex flex-col gap-3">{rows.map(([id, j]) => { const share = (j.cost / whole) * 100; return (
      <li key={id} className="grid grid-cols-[minmax(0,1fr)_auto_3rem] items-baseline gap-x-3 gap-y-1.5"><span className="truncate">{jobName(id)}</span><Tip text={`${j.calls.toLocaleString("en-US")} ${j.calls === 1 ? "request" : "requests"}`}><span tabIndex={0} className="tabular-nums">{money(j.cost)}</span></Tip><span className="text-right tabular-nums text-fg-2">{share < 1 ? "<1" : Math.round(share)}%</span><span aria-hidden className="col-span-3 h-2 overflow-hidden rounded-tiny bg-press"><span className="block h-full rounded-tiny bg-leaf" style={{ width: `${Math.max(0.5, share)}%` }} /></span></li>
    ); })}</ul>
  );
}
const short = (day: string) => new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));
/** One bar for each day. Pointing at a bar says its day and value; the same is in a table for whoever can't point. */
export function DayBars({ title, days, value, say }: { title: string; days: { day: string; note?: string }[]; value: (n: number) => number; say: (v: number) => string }) {
  const all = days.map((_, n) => value(n)), most = Math.max(...all, 0), mid = Math.floor((days.length - 1) / 2);
  return (
    <figure className="m-0 min-w-0">
      <figcaption className="flex items-baseline justify-between gap-3 pb-3"><span className="font-semibold">{title}</span><span className="text-meta tabular-nums text-fg-2">Most in a day: {say(most)}</span></figcaption>
      <div aria-hidden className="flex h-36 items-end gap-0.5 border-b border-line-3">{days.map((d, n) => <Tip key={d.day} text={`${short(d.day)}: ${say(all[n]!)}${d.note ? `, ${d.note}` : ""}`}><span className="group flex h-full min-w-0 flex-1 items-end"><span className={cx("w-full rounded-t-[4px]", all[n] ? "bg-leaf group-hover:bg-lime" : "bg-press group-hover:bg-line-3")} style={{ height: all[n] ? `max(3px, ${(all[n]! / most) * 100}%)` : 2 }} /></span></Tip>)}</div>
      <div aria-hidden className="flex justify-between pt-1.5 text-caption text-fg-2"><span>{short(days[0]!.day)}</span>{days.length > 4 && <span>{short(days[mid]!.day)}</span>}<span>{short(days.at(-1)!.day)}</span></div>
      <table className="sr-only"><caption>{title}</caption><tbody>{days.map((d, n) => <tr key={d.day}><th scope="row">{short(d.day)}</th><td>{say(all[n]!)}</td></tr>)}</tbody></table>
    </figure>
  );
}
export const PERIODS = ["7", "30", "90"] as const;
export type Period = (typeof PERIODS)[number];
export const periodName = (d: Period) => `Last ${d} days`;
