import { useEffect, useState } from "react";
import type { LaunchStep } from "../engine/protocol";

// Shown only when the engine isn't ready within about 400 ms; after 10 s it
// says what it's waiting on and offers Retry (docs/Plan.md 10.4c).

const STEPS: { step: LaunchStep; text: string }[] = [
  { step: "starting", text: "Starting climbOS" },
  { step: "opening_workspace", text: "Opening your workspace" },
  { step: "ready", text: "Ready" },
];

export function LaunchScreen({ step, stopped, onRetry }: { step: LaunchStep; stopped: boolean; onRetry: () => void }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    const t = setTimeout(() => setSlow(true), 10_000);
    return () => clearTimeout(t);
  }, [step]);

  const index = STEPS.findIndex((s) => s.step === step);
  const percent = Math.round(((index + 1) / STEPS.length) * 100);
  const text = stopped ? "climbOS's engine stopped" : (STEPS[index]?.text ?? "Starting climbOS");

  return (
    <div data-tauri-drag-region className="flex h-full flex-col items-center justify-center bg-shell">
      <div className="w-72">
        <p className="text-title text-fg">{text}</p>
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-line-2" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label={text}>
          <div className="h-full rounded-full bg-pine transition-[width] duration-300" style={{ width: `${stopped ? 100 : percent}%` }} />
        </div>
        {(slow || stopped) && (
          <div className="mt-4">
            <p className="text-meta text-fg-2">{stopped ? "Your changes are saved on this Mac." : "This is taking longer than usual. Still waiting on the engine."}</p>
            <button type="button" onClick={onRetry} className="mt-3 inline-flex h-8 items-center rounded-control bg-lime px-3 text-ui font-medium text-lime-ink hover:bg-lime-hover">
              Retry
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
