import { useEffect, useRef, useState } from "react";
import type { EngineStatus, SyncState } from "../engine/protocol";
import { syncLabel, type SyncTone } from "./sync-label";

const DOT: Record<SyncTone, string> = {
  good: "bg-leaf",
  busy: "bg-blue",
  warn: "bg-amber",
  bad: "bg-red",
  quiet: "bg-fg-3",
};

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

/** The always-visible sync status in the sidebar footer, with its details panel (docs/Plan.md 10.5). */
export function SyncIndicator({ state, status, onRetry }: { state: SyncState; status: EngineStatus | null; onRetry: () => void }) {
  const now = useNow(1000);
  const label = syncLabel(state, now);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={box} className="relative">
      {open && (
        <div role="dialog" aria-label="Sync details" className="absolute bottom-full left-0 z-30 mb-2 w-72 rounded-control border border-line-2 bg-surface p-3 shadow-md">
          <p className="text-section-title text-fg">{label.text}</p>
          <p className="selectable mt-0.5 text-meta text-fg-2">{label.detail}</p>
          <dl className="mt-3 grid grid-cols-[1fr_auto] gap-x-3 gap-y-1.5 text-meta">
            <dt className="text-fg-2">Changes to send</dt>
            <dd className="text-fg tabular-nums">{(status?.pendingChanges ?? 0).toLocaleString("en-US")}</dd>
            <dt className="text-fg-2">Changes to receive</dt>
            <dd className="text-fg tabular-nums">0</dd>
            <dt className="text-fg-2">File transfers</dt>
            <dd className="text-fg">None</dd>
            <dt className="text-fg-2">Jobs on this Mac</dt>
            <dd className="text-fg tabular-nums">{status?.helpers.length ?? 0}</dd>
          </dl>
          {label.action === "retry" && (
            <button type="button" onClick={onRetry} className="mt-3 inline-flex h-8 w-full items-center justify-center rounded-control bg-lime text-ui font-medium text-lime-ink hover:bg-lime-hover">
              Retry now
            </button>
          )}
        </div>
      )}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex h-8 w-full items-center gap-2 rounded-control px-2 text-left text-meta text-fg-2 hover:bg-hover hover:text-fg"
      >
        <span aria-hidden className={`size-2 shrink-0 rounded-full ${DOT[label.tone]} ${label.tone === "busy" ? "animate-pulse" : ""}`} />
        <span className="truncate">{label.text}</span>
      </button>
    </div>
  );
}
