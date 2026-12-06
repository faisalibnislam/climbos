"use client";

// Settings › This Mac › Background work: the choice (saved as soon as it's picked) and, under it, what background
// work is doing now, at what speed and why, with a bar for each job running. Read every 3 s while anything runs,
// every 10 s otherwise.

import { useCallback, useEffect, useRef, useState } from "react";
import { Card, Pill, RadioGroup, Skeleton, toast } from "@/components/ui";
import { ProgressBar } from "@/components/progress";
import { engineApi } from "@/desktop/data/engine";
import { BACKGROUND_MODES, backgroundBusy, speedLabel, speedTone, type BackgroundJob, type BackgroundMode, type BackgroundState } from "@/lib/background-work";

const PATH = "/__climbos/background-work" as const;

function Job({ j }: { j: BackgroundJob }) {
  const what = [j.stage, j.detail].filter(Boolean).join(" · ");
  return (
    <li className="flex flex-col gap-1.5" data-background-job={j.key}>
      <div className="flex items-center justify-between gap-3">
        <p className="truncate text-ui font-medium">{j.label}</p>
        {j.speed ? <Pill tone={j.paused ? "neutral" : speedTone(j.speed)}>{j.paused ? "Paused" : speedLabel(j.speed)}</Pill> : null}
      </div>
      <ProgressBar percent={j.percent ?? null} label={j.label} />
      {what ? (
        <p className="truncate text-meta text-fg-2" aria-live="polite">
          {what}
        </p>
      ) : null}
      {j.paused ? <p className="text-meta text-fg-2">Waiting: {j.paused}</p> : j.why ? <p className="text-meta text-fg-2">{j.why}</p> : null}
      {j.slow ? <p className="text-meta text-fg-2">Slow: {j.slow}</p> : null}
    </li>
  );
}

export function BackgroundWork() {
  const [state, setState] = useState<BackgroundState | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [saving, setSaving] = useState<BackgroundMode | null>(null);
  const [savedNote, setSavedNote] = useState(false);
  const saved = useRef<BackgroundMode | null>(null);

  const read = useCallback(
    () =>
      engineApi<BackgroundState>(PATH).then(
        (s) => {
          setState(s);
          saved.current = s.mode;
          setFailed(null);
        },
        (e: unknown) => setFailed(e instanceof Error ? e.message : "climbOS couldn't read this Mac's background work."),
      ),
    [],
  );

  const busy = backgroundBusy(state);
  // At once, then every 3 s while anything runs (10 s otherwise).
  useEffect(() => {
    const first = setTimeout(() => void read(), 0);
    return () => clearTimeout(first);
  }, [read]);
  useEffect(() => {
    const t = setInterval(() => void read(), busy ? 3_000 : 10_000);
    return () => clearInterval(t);
  }, [busy, read]);

  async function choose(mode: BackgroundMode) {
    if (!state || mode === state.mode) return;
    setSavedNote(false);
    const before = state.mode;
    setState({ ...state, mode });
    setSaving(mode);
    try {
      setState(await engineApi<BackgroundState>(PATH, { mode }));
      saved.current = mode;
      setSavedNote(true);
    } catch (e) {
      setState((s) => (s ? { ...s, mode: before } : s));
      toast(e instanceof Error ? e.message : "climbOS couldn't save that.", { tone: "error" });
    } finally {
      setSaving(null);
    }
  }

  if (!state) {
    return failed ? (
      <Card className="p-5">
        <p className="text-meta text-red">{failed}</p>
      </Card>
    ) : (
      <div className="flex flex-col gap-4" aria-busy="true" aria-label="Loading">
        <Skeleton className="h-44 rounded-card" />
        <Skeleton className="h-24 rounded-card" />
      </div>
    );
  }

  const d = state.decision;
  return (
    <>
      <Card className="flex flex-col gap-3 p-5">
        <div className="flex items-center justify-between gap-3">
          <p className="text-ui font-medium" id="background-mode">
            When climbOS works in the background
          </p>
          <p className="text-meta text-fg-2" aria-live="polite">
            {saving ? "Saving…" : savedNote ? "Saved" : ""}
          </p>
        </div>
        <RadioGroup aria-labelledby="background-mode" value={state.mode} onValueChange={(v) => void choose(v as BackgroundMode)} disabled={saving !== null} options={BACKGROUND_MODES} />
        <p className="text-meta text-fg-2">This Mac only. Paid lookups never start on their own, whatever you choose.</p>
      </Card>
      <Card className="flex flex-col gap-3 p-5" data-background-speed={d.speed}>
        <div className="flex items-center justify-between gap-3">
          <p className="text-ui font-medium">Now</p>
          <Pill tone={speedTone(d.speed)}>{speedLabel(d.speed)}</Pill>
        </div>
        <p className="text-meta text-fg-2" aria-live="polite">
          {d.why}
        </p>
        {state.jobs.length ? (
          <ul className="flex flex-col gap-4" aria-label="Background work running">
            {state.jobs.map((j) => (
              <Job key={j.key} j={j} />
            ))}
          </ul>
        ) : (
          <p className="text-meta text-fg-2">Nothing is running in the background right now.</p>
        )}
        {failed ? <p className="text-meta text-red">Couldn&apos;t refresh: {failed}</p> : null}
      </Card>
    </>
  );
}
