"use client";
import { Button, cx, Meter } from "./kit";

/** Long work with a known size: how far it is, what is slow about it, and whether the page can be closed. */
export function Job({ text, done, total, slow, canLeave, onStop, className }: { text: string; done: number; /** null: not known yet. */ total: number | null; slow?: string; canLeave?: boolean; onStop?: () => void; className?: string }) {
  return (
    <div role="status" className={cx("flex flex-col gap-1.5", className)}>
      <div className="flex items-baseline justify-between gap-3"><span className="font-medium">{text}</span>{total !== null && <span className="text-meta tabular-nums text-fg-2">{done.toLocaleString()} of {total.toLocaleString()}</span>}</div>
      {total === null ? <div className="h-1.5 overflow-hidden rounded-full bg-press"><div className="slide h-full w-[35%] rounded-full bg-leaf" /></div> : <Meter label={text} value={done} total={total} />}
      {(slow || canLeave || onStop) && <div className="flex items-center justify-between gap-3"><p className="text-meta text-fg-2">{[slow, canLeave && "You can close this page."].filter(Boolean).join(" ")}</p>{onStop && <Button size="small" onClick={onStop}>Stop</Button>}</div>}
    </div>
  );
}
