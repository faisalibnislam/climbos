"use client";

import { useCallback, useState } from "react";
// Direct imports, not the @/components/ui barrel (see setting-fields.tsx).
import { Button, Pill } from "@/components/ui";
import { useVisiblePoll } from "@/lib/visible-poll";
import { Switch } from "@/components/ui/choices";
import { useConfirm } from "@/components/ui/confirm";
import { ProgressBar } from "@/components/progress";
import { Disclosure } from "@/components/ui/disclosure";
import { ModelManagerPanel, type DownloadRow, type ManagerView } from "../models/model-manager";
import { LocalAiSection, type AiView } from "./local-ai";
import { DuplicateAiSetting } from "./duplicate-ai";

// Admin › Local AI models (Mac app only, docs/mac-architecture-plan.md 2b):
// the model manager (catalogue, updates, overrides, team Macs), the per-step
// switches and the AI router. Engines without the manager get the older list:
// which models this Mac uses for its memory, what's downloaded and its size, a
// download in progress with its speed, Remove. The engine answers at
// /__climbos/models (apps/mac/src/engine/models/api.ts).

type Model = { name: string; label: string; purpose: string; licence: string; bytes: number; installed: boolean; forThisMac: boolean; memory: number; sha256?: string };
type Step = { step: string; label: string; description: string; on: boolean; ready: boolean };
type View = {
  tier: "8gb" | "16gb" | "24gb" | "32gb";
  totalMemory: number;
  paused: string | null;
  installing: { name: string; received: number; total: number; startedAt: number; error?: string; label?: string; staging?: boolean; bytesPerSecond?: number | null; secondsLeft?: number | null; slow?: boolean } | null;
  /** Every download: running, waiting its turn (with its place), background work paused for someone's (engines from 1.2.03 on). */
  downloads?: DownloadRow[];
  source: string;
  models: Model[];
  steps: Step[];
  usedBytes: number;
  canManage: boolean;
  /** The AI router (engines from this branch on). */
  ai?: AiView;
  /** The model manager (engines from feat/model-manager on). */
  manager?: ManagerView;
};

const TIER: Record<View["tier"], string> = {
  "8gb": "This Mac gets the embedding and entity models (8 GB tier).",
  "16gb": "This Mac also gets Qwen3 1.7B (16 GB tier).",
  "24gb": "This Mac gets Qwen3 4B for enrichment and may load models up to 9B for the AI features (24 GB tier).",
  "32gb": "This Mac gets Qwen3 4B for enrichment and may load every model, up to the 35B mixture of experts, for the AI features (32 GB or more).",
};

const size = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);

export function LocalModelsPanel() {
  const [view, setView] = useState<View | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const ask = useConfirm();

  const load = useCallback(async () => {
    try {
      const r = await fetch("/__climbos/models", { cache: "no-store" });
      if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { message?: string }).message ?? "Couldn't read the local models.");
      setView((await r.json()) as View);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const downloading = Boolean((view?.installing && !view.installing.error) || view?.downloads?.length);
  // Every second while downloading or the manager works (the bar), else every 5 s; only while the window is visible.
  useVisiblePoll(load, downloading || view?.manager?.work ? 1000 : 5000);

  const post = async (path: string, body: object, what: string): Promise<Record<string, unknown> | null> => {
    setBusy(what);
    setProblem(null);
    try {
      const r = await fetch(`/__climbos/models/${path}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
      const out = (await r.json()) as View & { message?: string };
      if (!r.ok) throw new Error(out.message ?? "That didn't work.");
      setView((v) => (v ? { ...v, ...out } : v));
      return out as unknown as Record<string, unknown>;
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setBusy(null);
      void load();
    }
  };

  if (!view) {
    return (
      <div className="flex flex-col gap-2 p-4">
        <ProgressBar label="Reading the local models" />
        <p className="text-meta text-fg-2">Reading which models this Mac has…</p>
      </div>
    );
  }

  const ins = view.installing;
  const insModel = ins ? view.models.find((m) => m.name === ins.name) : null;
  const elapsed = ins?.startedAt ? (Date.now() - ins.startedAt) / 1000 : 0;
  const speed = ins && elapsed > 1 ? ins.received / elapsed : 0;
  const remaining = speed > 0 && ins ? Math.round((ins.total - ins.received) / speed) : null;

  return (
    <div className="flex flex-col divide-y divide-line">
      <div className={view.manager && !view.paused && !problem ? "hidden" : "flex flex-col gap-1 px-4 py-3"}>
        {view.manager ? null : (
          <>
            <p className="text-ui text-fg">{TIER[view.tier]}</p>
            <p className="text-meta text-fg-2">
              {size(view.usedBytes)} downloaded. Models come from {view.source}, are checked against their checksum and stay on this Mac. Page text never leaves it.
            </p>
          </>
        )}
        {view.paused ? <p className="text-meta text-amber">{view.paused}</p> : null}
        {problem ? (
          <p role="alert" className="text-meta text-red">
            {problem}
          </p>
        ) : null}
        {ins?.error && !view.manager ? (
          <p role="alert" className="text-meta text-red">
            {ins.error}
          </p>
        ) : null}
      </div>

      {view.manager ? (
        <ModelManagerPanel
          m={view.manager}
          downloads={view.downloads ?? (ins && !ins.error ? [{ ...ins, label: insModel?.label ?? ins.label ?? ins.name, state: "running" }] : [])}
          post={post}
          busy={busy}
          settings={
            <>
              <Steps view={view} busy={busy} post={post} />
          <DuplicateAiSetting />
              {view.ai ? <LocalAiSection ai={view.ai} canManage={view.canManage} save={async (body, what) => void (await post("ai", body, what))} /> : null}
            </>
          }
        />
      ) : null}

      {!view.manager && ins && !ins.error && insModel ? (
        <div className="flex flex-col gap-2 px-4 py-3">
          <ProgressBar percent={ins.total ? (100 * ins.received) / ins.total : null} label={`Downloading ${insModel.label}`} />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="tnum text-meta text-fg-2">
              Downloading {insModel.label}: {size(ins.received)} of {size(ins.total)}
              {speed > 0 ? `, ${size(speed)}/s` : ""}
              {remaining !== null && remaining > 5 ? `, about ${remaining >= 90 ? `${Math.round(remaining / 60)} min` : `${remaining} s`} left` : ""}
              {speed > 0 && speed < 2e6 ? ". The connection is slow; it resumes where it stopped if you leave." : ""}
            </p>
            {view.canManage ? (
              <Button size="sm" variant="secondary" pending={busy === "cancel"} onClick={() => void post("cancel", {}, "cancel")}>
                Stop
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {(view.manager ? [] : view.models).map((m) => (
        <div key={m.name} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-4 py-3">
          <div className="flex min-w-0 flex-1 basis-72 flex-col gap-0.5">
            <p className="flex flex-wrap items-center gap-2 text-ui font-medium text-fg">
              {m.label}
              {m.installed ? <Pill tone="good">Downloaded</Pill> : null}
              {!m.forThisMac ? <Pill>Not for this Mac</Pill> : null}
            </p>
            <p className="text-meta text-fg-2">{m.purpose}</p>
            <p className="tnum text-meta text-fg-2">
              {size(m.bytes)} on disk, about {size(m.memory)} while running · {m.licence}
              {m.sha256 ? ` · SHA-256 ${m.sha256.slice(0, 12)}…` : ""}
            </p>
          </div>
          {view.canManage ? (
            m.installed ? (
              <Button
                size="sm"
                variant="secondary"
                pending={busy === `remove:${m.name}`}
                onClick={async () => {
                  const ok = await ask({ title: `Remove ${m.label}?`, body: `Frees ${size(m.bytes)}. The steps that use it stop until it's downloaded again.`, confirmLabel: "Remove", destructive: true });
                  if (ok) void post("remove", { name: m.name }, `remove:${m.name}`);
                }}
              >
                Remove
              </Button>
            ) : m.forThisMac ? (
              <Button size="sm" variant="secondary" pending={busy === `install:${m.name}`} onClick={() => void post("install", { name: m.name }, `install:${m.name}`)}>
                Download {size(m.bytes)}
              </Button>
            ) : null
          ) : null}
        </div>
      ))}

      {view.manager ? null : (
        <>
          <Steps view={view} busy={busy} post={post} />
          <DuplicateAiSetting />
          {view.ai ? <LocalAiSection ai={view.ai} canManage={view.canManage} save={async (body, what) => void (await post("ai", body, what))} /> : null}
        </>
      )}
    </div>
  );
}

/** The local-model steps (which parts of enrichment and search use the models), each with its switch. */
function Steps({ view, busy, post }: { view: View; busy: string | null; post: (path: string, body: object, what: string) => Promise<unknown> }) {
  return (
    <Disclosure summary={<span className="text-ui text-fg">Where enrichment and search use the models</span>} panelClassName="pl-5">
      <ul className="flex flex-col divide-y divide-line">
        {view.steps.map((s) => (
          <li key={s.step} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-2">
            <div className="flex min-w-0 flex-1 basis-72 flex-col gap-0.5">
              <p className="text-ui text-fg">{s.label}</p>
              <p className="text-meta text-fg-2">{s.ready || s.step === "learned_scoring" ? s.description : `${s.description} Download its model first.`}</p>
            </div>
            <Switch checked={s.on} disabled={!view.canManage || busy === `switch:${s.step}`} aria-label={s.label} onCheckedChange={(on: boolean) => void post("switches", { [s.step]: on }, `switch:${s.step}`)} />
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}
