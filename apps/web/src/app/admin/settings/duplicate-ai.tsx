"use client";

import { useCallback, useState } from "react";
import { useVisiblePoll } from "@/lib/visible-poll";
import { Switch } from "@/components/ui/choices";
import { ProgressBar } from "@/components/progress";
import { localRpc } from "../directory/local-file";

// Admin › Local AI models (Mac app only): local AI for Directory duplicates (apps/mac/src-tauri/src/directory/dup_ai).
// One switch, with what each part's quality check said on this Mac, why it waits (the Mac in use or on battery), the
// pairs waiting for the pair check, and the job's bar while it runs. RPCs climbos_directory_dup_ai(_set).

type Part = { checked: boolean; passed: boolean; current: boolean; model?: string | null; pass_rate?: number; examples?: number; why?: string; checked_at?: string | null };
type Progress = { stage?: string; detail?: string; percent?: number; slow?: string | null; paused?: string | null };
export type DupAiView = {
  on: boolean;
  can_manage: boolean;
  waiting: string | null;
  installed: { e5: boolean; gliner: boolean; qwen: { name: string; label: string }[] };
  parts: { titles: Part; names: Part; pairs: Part };
  active: { titles: boolean; names: boolean; pairs: string | null; groups: boolean };
  pairs: { open: number; looked: number; same: number; different: number; not_sure: number };
  job: { id: string; status: string; progress: Progress | null; result: Progress | null } | null;
};

const fmt = (n: number) => n.toLocaleString("en-GB");

/** One part in one line: on, waiting for its check, failed (why), or its model isn't downloaded. */
export function partLine(name: string, model: string, installed: boolean, part: Part, on: boolean): string {
  if (!installed) return `${name}: download ${model} first`;
  if (!part.checked || !part.current) return `${name}: quality check waits for an idle Mac`;
  if (!part.passed) return `${name}: off, its quality check ${part.why ?? "failed"}`;
  return `${name}: ${on ? "on" : "passed"}, ${part.why ?? "passed"}`;
}

export function DuplicateAiSetting() {
  const [view, setView] = useState<DupAiView | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setView(await localRpc<DupAiView>("climbos_directory_dup_ai"));
      setProblem(null);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "Couldn't read local AI for duplicates.");
    }
  }, []);
  const running = view?.job?.status === "running";
  useVisiblePoll(load, running ? 1000 : 10000);

  if (!view) return problem ? <p className="py-2 text-meta text-red">{problem}</p> : null;
  const p = view.job?.progress ?? null;
  const qwen = view.installed.qwen.length ? view.installed.qwen[0].label : "a Qwen model";
  const pending = view.pairs.open > 0 ? `${fmt(view.pairs.open)} ${view.pairs.open === 1 ? "pair waits" : "pairs wait"} for local AI` : null;
  const looked = view.pairs.looked > 0 ? `${fmt(view.pairs.looked)} looked at: ${fmt(view.pairs.same)} same, ${fmt(view.pairs.different)} different, ${fmt(view.pairs.not_sure)} not sure` : null;

  return (
    <div className="flex flex-col gap-1 py-2" aria-label="Local AI for duplicates">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-72 flex-col gap-0.5">
          <p className="text-ui text-fg">Duplicate check with local AI</p>
          <p className="truncate text-meta text-fg-2">Title and name checks run anytime; the pair check waits for an idle, plugged-in Mac. Never merges.</p>
        </div>
        <Switch
          checked={view.on}
          disabled={!view.can_manage || busy}
          aria-label="Duplicate check with local AI"
          onCheckedChange={async (on: boolean) => {
            setBusy(true);
            try {
              setView(await localRpc<DupAiView>("climbos_directory_dup_ai_set", { on }));
              setProblem(null);
            } catch (e) {
              setProblem(e instanceof Error ? e.message : "That didn't save.");
            } finally {
              setBusy(false);
            }
          }}
        />
      </div>
      {view.on ? (
        <ul className="flex flex-col gap-0.5">
          <li className="truncate text-meta text-fg-2">{partLine("Same job title (e5)", "e5", view.installed.e5, view.parts.titles, view.on)}</li>
          <li className="truncate text-meta text-fg-2">{partLine("Names that aren't people (GLiNER)", "GLiNER", view.installed.gliner, view.parts.names, view.on)}</li>
          <li className="truncate text-meta text-fg-2">{partLine("Pairs at 70–94% (Qwen)", qwen, view.installed.qwen.length > 0, view.parts.pairs, view.on)}</li>
          {[pending, looked].filter(Boolean).length ? <li className="tnum truncate text-meta text-fg-2">{[pending, looked].filter(Boolean).join(" · ")}</li> : null}
        </ul>
      ) : null}
      {running && p ? (
        <div className="flex flex-col gap-1 pt-1">
          <ProgressBar percent={typeof p.percent === "number" ? p.percent : null} label={p.stage ?? "Checking duplicates with local AI"} />
          <p className="tnum truncate text-meta text-fg-2">
            {p.stage}
            {p.detail ? ` · ${p.detail}` : ""}
          </p>
          {p.slow ? <p className="truncate text-meta text-fg-2">{p.slow}</p> : null}
        </div>
      ) : view.on && view.waiting && (pending || !view.parts.pairs.checked) ? (
        <p className="truncate text-meta text-amber">{view.waiting}</p>
      ) : null}
      {problem ? (
        <p role="alert" className="text-meta text-red">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
