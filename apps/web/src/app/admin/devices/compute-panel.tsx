"use client";

import { useCallback, useId, useState } from "react";
import { Disclosure, NumberInput, Switch } from "@/components/ui";
import { AutoFieldFrame, SaveStatus, useAutosave } from "@/components/autosave";
import type { SaveResult } from "@/lib/autosave";
import { useVisiblePoll } from "@/lib/visible-poll";

// Admin › Devices › Background work in the Mac app (docs/local-compute-plan.md, local compute phase 1):
// whether this Mac may do the team's background work right now and why not, each Mac's pause and limits
// and what it can do, the team's defaults (Owners and Admins), and the paid services' team budget this
// month. The engine answers /__climbos/devices/compute (apps/mac/src/engine/compute/api.ts).

type Controls = { paused: boolean; cpuShare: number; hoursPerDay: number; bandwidthMbPerDay: number; own: Partial<Record<string, unknown>>; teamPaused: boolean; updatedBy: string | null; updatedAt: string | null };
type Capability = { tier: "8gb" | "16gb" | "24gb"; memoryGb: number; cores: number; models: string[]; diskFreeGb: number | null; port25: { ok: boolean; at: number } | null; background?: { mode?: string } };

// Each Mac's own Background work setting (Settings › This Mac on that Mac), as it reports it.
const BACKGROUND_MODE: Record<string, string> = { paused: "Background work paused", keep_fast: "Keeps the Mac fast", balanced: "Background work balanced", high: "Background work at high priority" };
type Live = { mayWork: boolean; reasons: string[]; reasonText: string[]; calmSecs: number; monitor: { cpuShare: number; avgSampleUs: number; intervalMs: number } };
type Budget = { provider: string; unit: string; cap: number; spent: number; held: number; remaining: number };
type View = {
  thisDevice: string | null;
  canManage: boolean;
  team: Controls;
  devices: { deviceId: string; name: string; controls: Controls; capability: Capability | null; reportedAt: string | null }[];
  live: Live | null;
  budget: Budget[] | null;
  lastRefusal: { provider: string; message: string; at: number } | null;
};

const PROVIDER_LABEL: Record<string, string> = { hunter: "Hunter", dataforseo: "DataForSEO" };

const amount = (n: number, unit: string) => (unit === "usd" ? `$${n.toFixed(2)}` : `${n.toLocaleString("en", { maximumFractionDigits: 1 })} ${unit}`);

async function save(deviceId: string, change: Record<string, unknown>): Promise<SaveResult> {
  try {
    const r = await fetch("/__climbos/devices/compute", { method: "POST", body: JSON.stringify({ deviceId, ...change }), headers: { "content-type": "application/json" } });
    if (r.ok) return { ok: true };
    return { error: ((await r.json().catch(() => ({}))) as { message?: string }).message ?? "Couldn't save" };
  } catch {
    return { error: "Couldn't save" };
  }
}

function capabilityLine(c: Capability | null): string {
  if (!c) return "Hasn't reported what it can do yet";
  const parts = [`${c.memoryGb} GB memory`, `${c.cores} cores`, c.models.length ? `${c.models.length} local AI model${c.models.length === 1 ? "" : "s"}` : "No local AI models"];
  if (c.port25) parts.push(c.port25.ok ? "Can check email addresses itself" : "Port 25 blocked on its network");
  if (c.diskFreeGb !== null) parts.push(`${c.diskFreeGb}+ GB free`);
  const mode = c.background?.mode ? BACKGROUND_MODE[c.background.mode] : undefined;
  if (mode) parts.push(mode);
  return parts.join(" · ");
}

function NumberField({ label, hint, initial, min, max, step, save: onSave, disabled }: { label: string; hint?: string; initial: number; min: number; max: number; step: number; save: (v: number) => Promise<SaveResult>; disabled: boolean }) {
  const id = useId();
  const auto = useAutosave<number>({ initial, save: onSave, validate: (v) => (!Number.isFinite(v) || v < min || v > max ? `Pick a number from ${min} to ${max}.` : null) });
  return (
    <AutoFieldFrame label={label} htmlFor={id} hint={hint} state={auto.state} onRetry={() => void auto.retry()}>
      <NumberInput id={id} defaultValue={initial} min={min} max={max} step={step} disabled={disabled} stepper onValueChange={(v) => v !== null && auto.change(v)} />
    </AutoFieldFrame>
  );
}

function Limits({ deviceId, controls, team, disabled }: { deviceId: string; controls: Controls; team: Controls | null; disabled: boolean }) {
  const hint = (v: string) => (team ? `Team default: ${v}` : undefined);
  return (
    <div className="grid gap-4 pt-3 min-[720px]:grid-cols-3">
      <NumberField label="CPU share (%)" hint={hint(`${team?.cpuShare}%`)} initial={controls.cpuShare} min={5} max={100} step={5} disabled={disabled} save={(v) => save(deviceId, { cpuShare: v })} />
      <NumberField label="Hours a day" hint={hint(`${team?.hoursPerDay} h`)} initial={controls.hoursPerDay} min={0} max={24} step={0.5} disabled={disabled} save={(v) => save(deviceId, { hoursPerDay: v })} />
      <NumberField
        label="Data a day (GB)"
        hint={hint(`${(team?.bandwidthMbPerDay ?? 0) / 1024} GB`)}
        initial={Math.round((controls.bandwidthMbPerDay / 1024) * 10) / 10}
        min={0}
        max={976}
        step={0.5}
        disabled={disabled}
        save={(v) => save(deviceId, { bandwidthMbPerDay: Math.round(v * 1024) })}
      />
    </div>
  );
}

function PauseSwitch({ deviceId, paused, teamPaused, disabled, onSaved }: { deviceId: string; paused: boolean; teamPaused: boolean; disabled: boolean; onSaved: () => void }) {
  const [on, setOn] = useState(!paused);
  const auto = useAutosave<boolean>({
    initial: paused,
    delay: 0,
    save: async (v) => {
      const r = await save(deviceId, { paused: v });
      onSaved();
      return r;
    },
  });
  return (
    <div className="flex shrink-0 items-center gap-2">
      <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />
      <Switch
        checked={on && !teamPaused}
        disabled={disabled || teamPaused}
        aria-label={on ? "Pause background work on this Mac" : "Let this Mac work when idle"}
        onCheckedChange={(c) => {
          setOn(c);
          auto.change(!c);
        }}
      />
    </div>
  );
}

export function ComputePanel() {
  const [data, setData] = useState<View | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/__climbos/devices/compute", { cache: "no-store" });
      if (r.ok) {
        setData((await r.json()) as View);
        setProblem(null);
      } else setProblem("Couldn't load the background work settings.");
    } catch {
      setProblem("Couldn't load the background work settings.");
    }
  }, []);

  // Every 5 s while the window is visible (this Mac's live state; teammates' changes arrive by sync).
  useVisiblePoll(load, 5000);

  if (!data) {
    return problem ? (
      <p className="text-meta text-red">{problem}</p>
    ) : (
      <div className="h-1.5 w-48 overflow-hidden rounded-full bg-line-2" role="progressbar" aria-label="Loading background work">
        <div className="h-full w-2/5 animate-pulse rounded-full bg-pine" />
      </div>
    );
  }

  const live = data.live;
  const liveText = !live ? "Background work runs only in the climbOS app" : live.mayWork ? "Working when there's work" : `Not working now: ${live.reasonText.join(" · ")}`;
  const liveDetail = live
    ? `Starts after 3 quiet minutes on power; stops the moment you use this Mac. Checking costs ${(live.monitor.cpuShare * 100).toFixed(3)}% of one core.`
    : "Open climbOS on a Mac to see its state.";

  return (
    <section className="flex flex-col gap-4" aria-labelledby="compute-title">
      <div>
        <h2 id="compute-title" className="text-section-title text-fg">
          Background work
        </h2>
        <p className="mt-0.5 truncate text-meta text-fg-2">Idle, plugged-in Macs share the team&apos;s background work and stop when someone uses them.</p>
      </div>

      <div className="flex items-center gap-3 rounded-card border border-line px-4 py-3">
        <span aria-hidden className={`size-2 shrink-0 rounded-full ${live?.mayWork ? "bg-leaf" : "bg-fg-3"}`} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-ui font-medium text-fg">This Mac · {liveText}</p>
          <p className="truncate text-meta text-fg-2">{liveDetail}</p>
        </div>
      </div>

      <div className="overflow-hidden rounded-card border border-line">
        {data.devices.map((d, i) => {
          const mine = d.deviceId === data.thisDevice;
          const editable = mine || data.canManage;
          return (
            <div key={d.deviceId} className={`px-4 py-3 ${i ? "border-t border-line" : ""}`}>
              <div className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-ui font-medium text-fg">
                    {d.name}
                    {mine ? <span className="font-normal text-fg-2"> · This Mac</span> : null}
                  </p>
                  <p className="truncate text-meta text-fg-2">
                    {d.controls.teamPaused ? "Paused for the whole team · " : d.controls.paused ? "Paused · " : ""}
                    {capabilityLine(d.capability)}
                  </p>
                </div>
                <PauseSwitch deviceId={d.deviceId} paused={d.controls.paused && !d.controls.teamPaused} teamPaused={d.controls.teamPaused} disabled={!editable} onSaved={() => void load()} />
              </div>
              {editable ? (
                <Disclosure summary={<span className="text-meta text-fg-2">Limits</span>} className="mt-1" summaryClassName="py-1">
                  <Limits deviceId={d.deviceId} controls={d.controls} team={data.team} disabled={!editable} />
                </Disclosure>
              ) : null}
            </div>
          );
        })}
      </div>

      {data.canManage ? (
        <div className="rounded-card border border-line p-4">
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-section-title text-fg">Team defaults</p>
              <p className="mt-0.5 truncate text-meta text-fg-2">Every Mac uses these unless its own limits are set.</p>
            </div>
            <span className="text-meta text-fg-2">Every Mac works when idle</span>
            <PauseSwitch deviceId="*" paused={data.team.paused} teamPaused={false} disabled={false} onSaved={() => void load()} />
          </div>
          <Limits deviceId="*" controls={data.team} team={null} disabled={false} />
        </div>
      ) : null}

      <div className="rounded-card border border-line p-4">
        <p className="text-section-title text-fg">Paid services this month</p>
        <p className="mt-0.5 truncate text-meta text-fg-2">One budget for the whole team, checked in the climbOS cloud before every paid call.</p>
        {data.budget === null ? (
          <p className="mt-3 text-meta text-fg-2">Can&apos;t reach the climbOS cloud right now, so paid services wait.</p>
        ) : data.budget.length === 0 ? (
          <p className="mt-3 text-meta text-fg-2">No paid service has been used this month.</p>
        ) : (
          <div className="mt-3 flex flex-col gap-3">
            {data.budget.map((b) => {
              const used = b.spent + b.held;
              const share = b.cap > 0 ? Math.min(1, used / b.cap) : 1;
              return (
                <div key={b.provider}>
                  <div className="flex items-baseline justify-between gap-2 text-meta">
                    <span className="font-medium text-fg">{PROVIDER_LABEL[b.provider] ?? b.provider}</span>
                    <span className="text-fg-2 tabular-nums">
                      {amount(used, b.unit)} of {amount(b.cap, b.unit)}
                    </span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-line-2" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)} aria-label={`${PROVIDER_LABEL[b.provider] ?? b.provider} budget used`}>
                    <div className={`h-full rounded-full ${share >= 1 ? "bg-red" : "bg-leaf"}`} style={{ width: `${share * 100}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {data.lastRefusal ? <p className="mt-3 text-meta text-fg-2">Last held back: {data.lastRefusal.message}</p> : null}
      </div>
    </section>
  );
}
