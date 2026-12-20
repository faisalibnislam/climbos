"use client";
import { cx, Icon, Meter } from "./kit";

export function Stepper({ steps, at, done, onGo }: { steps: { id: string; title: string; note?: string }[]; at: string; done: string[]; onGo?: (id: string) => void }) {
  const now = steps.findIndex((s) => s.id === at);
  return (
    <>
      <div className="flex items-center gap-3 sm:hidden"><span className="shrink-0 font-medium">Step {now + 1} of {steps.length}: {steps[now]?.title}</span><Meter value={now + 1} total={steps.length} className="flex-1" /></div>
      <ol className="flex h-10 items-center gap-3 overflow-x-auto max-sm:hidden">
        {steps.map((s, n) => {
          const on = s.id === at, past = done.includes(s.id) && !on, inside = <><span className={cx("grid size-5 shrink-0 place-items-center rounded-full text-caption tabular-nums", past ? "bg-leaf text-white" : on ? "bg-lime-ink text-white" : "bg-hover text-fg-3")}>{past ? <Icon name="check" size={9} /> : n + 1}</span>{s.title}</>;
          return (
            <li key={s.id} aria-current={on ? "step" : undefined} className="flex shrink-0 items-center gap-3">
              {n > 0 && <span className="h-px w-6 bg-line-3" />}
              {past && onGo ? <button type="button" onClick={() => onGo(s.id)} className="flex items-center gap-2 rounded-chip text-fg-2 hover:text-fg">{inside}</button> : <span className={cx("flex items-center gap-2", on ? "font-medium" : past ? "text-fg-2" : "text-fg-3")}>{inside}</span>}
            </li>
          );
        })}
      </ol>
    </>
  );
}
