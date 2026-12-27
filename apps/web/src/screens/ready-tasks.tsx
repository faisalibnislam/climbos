"use client";
// The ready tasks over the task field of New test, with a line on what shows success and what visitors never do.
import { useState } from "react";
import { pickedTask, readyTask, READY_TASKS } from "@/lib/ready-tasks";
import { cx, Icon, textLink } from "@/ui/kit";
import type { Draft } from "./app";

type Typed = Pick<Draft, "task" | "goalPage" | "goalText">;
export function ReadyTasks({ d, set }: { d: Draft; set: (part: Partial<Draft>) => void }) {
  const picked = pickedTask(d), /* What somebody wrote before they pressed one, so a press never costs them their words. */ [typed, setTyped] = useState<Typed | null>(null);
  const pick = (t: (typeof READY_TASKS)[number]) => { if (!picked && d.task.trim()) setTyped({ task: d.task, goalPage: d.goalPage, goalText: d.goalText }); set(readyTask(d, t)); };
  return (
    <div className="flex flex-col gap-2.5">
      <div role="group" aria-label="Ready tasks" className="grid grid-cols-2 gap-2 @min-[640px]/page:grid-cols-4">
        {READY_TASKS.map((t) => { const on = t === picked; return (
          <button key={t.id} type="button" aria-pressed={on} onClick={() => pick(t)} className={cx("flex min-h-10 min-w-0 items-center gap-2 rounded-control border px-3 py-2 text-left font-medium transition-[border-color,background-color,box-shadow] duration-150", on ? "border-leaf bg-lime-soft/40 shadow-[0_0_0_1px_var(--leaf)]" : "border-line-2 bg-surface hover:border-line-3 hover:bg-surface-2")}>
            <Icon name={t.icon} size={13} className={cx("shrink-0", on ? "text-sage" : "text-fg-2")} /><span className="min-w-0">{t.title}</span>
          </button>
        ); })}
      </div>
      {picked && <p role="status" className="text-fg-2">{picked.shows(d)} {picked.never}</p>}
      {typed && picked && <button type="button" className={cx(textLink, "self-start")} onClick={() => { set(typed); setTyped(null); }}>Put back what I typed</button>}
    </div>
  );
}
