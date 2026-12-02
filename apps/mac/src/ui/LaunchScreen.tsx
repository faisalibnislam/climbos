import { useEffect, useState } from "react";
import type { LaunchProgress } from "../engine/protocol";

// Shown while climbOS starts (only when that takes longer than 400 ms): a
// progress bar and, always, what's happening and what's slow. After 10 s it
// offers Retry (docs/Plan.md 10.4c; owner rule: every wait over 0.5 s shows
// a bar with details).

const TITLES: Record<LaunchProgress["step"], string> = {
  starting: "Starting climbOS",
  opening_workspace: "Opening your workspace",
  updating_database: "Updating your database",
  needs_signin: "Welcome to climbOS",
  signing_in: "Signing in",
  joining_team: "Joining your team",
  starting_web: "Starting climbOS",
  ready: "Opening climbOS",
};

/** "3 of 40", or "28 of 2,852 MB" for bytes. */
export function launchCount(p: Pick<LaunchProgress, "done" | "total" | "unit">): string {
  const n = (v: number) => (p.unit === "bytes" ? Math.round(v / 1e6) : v).toLocaleString("en-US");
  return `${n(p.done ?? 0)} of ${n(p.total ?? 0)}${p.unit === "bytes" ? " MB" : ""}`;
}

export function LaunchScreen({ progress, error, onRetry }: { progress: LaunchProgress; error: string | null; onRetry: () => void }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    const t = setTimeout(() => setSlow(true), 10_000);
    return () => clearTimeout(t);
  }, [progress.step]);

  const determinate = progress.total !== undefined && progress.total > 0;
  const percent = determinate ? Math.round(((progress.done ?? 0) / progress.total!) * 100) : null;
  const title = error ? "climbOS ran into a problem" : TITLES[progress.step];

  return (
    <div className="flex h-full flex-col items-center justify-center bg-shell">
      <div className="w-80">
        <p className="text-title text-fg">{title}</p>
        <div
          className="mt-3 h-1.5 overflow-hidden rounded-full bg-line-2"
          role="progressbar"
          aria-label={title}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent ?? undefined}
        >
          {percent !== null ? (
            <div className="h-full rounded-full bg-pine transition-[width] duration-300" style={{ width: `${Math.max(4, percent)}%` }} />
          ) : (
            <div className="h-full w-2/5 animate-[launch-slide_1.2s_ease-in-out_infinite] rounded-full bg-pine" />
          )}
        </div>
        <p className="mt-2 text-meta text-fg-2">
          {error ?? progress.detail ?? "Starting"}
          {determinate && !error ? ` · ${launchCount(progress)}` : ""}
        </p>
        {(slow || error) && (
          <div className="mt-4">
            {!error && <p className="text-meta text-fg-2">This is taking longer than usual.</p>}
            <button type="button" onClick={onRetry} className="mt-3 inline-flex h-8 items-center rounded-control bg-lime px-3 text-ui font-medium text-lime-ink hover:bg-lime-hover">
              Retry
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
