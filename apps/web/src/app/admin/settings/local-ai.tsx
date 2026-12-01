"use client";

import { useEffect, useState } from "react";
import { Button, Pill } from "@/components/ui";
import { Switch } from "@/components/ui/choices";
import { NumberInput } from "@/components/ui/number-input";
import { Segmented } from "@/components/ui/segmented";
import { Tooltip } from "@/components/ui/tooltip";

// Admin › Settings › Local AI models, the AI router's part (docs/mac-architecture-plan.md stage 2b, "Local AI for
// every feature"): the model choice (Balanced, Faster, Higher quality), each feature's state with its gate scores,
// the language models by memory tier, the fallback log and "Use cloud only when needed", the cloud chain with each
// provider's status, and cloud AI spending against its limits. The engine answers it as `ai` in
// GET /__climbos/models and saves POST /__climbos/models/ai (apps/mac/src/engine/models/ai-admin.ts).

export type AiView = {
  mode: "balanced" | "faster" | "quality";
  modes: { mode: string; label: string; description: string }[];
  tier: string;
  llms: { name: string; label: string; tier: string; bytes: number; params: number; activeParams: number; installed: boolean; withinTier: boolean }[];
  gate: { generatedAt: string | null; machine: string | null; baseline: "cloud" | "fixture"; bar: { passRate: number; score: number; meaningfulGain: number } };
  features: {
    feature: string;
    label: string;
    kind: "interactive" | "background";
    state: "local" | "approved" | "cloud";
    model: string | null;
    why: string;
    models: { name: string; score: number; passRate: number; firstTokenMs: number; totalMs: number; memoryMb: number; bytes: number; approved: boolean; why: string }[];
  }[];
  fallbacks: { at: string; feature: string; reason: string; label: string; detail: string | null; tier: string | null }[];
  summary: { month: string; localRuns: number; cloudRuns: number; fallbacks: Record<string, number>; localShare: number; savedUsd: number };
  chain: { order: string[]; off: string[] };
  providers: { provider: string; label: string; on: boolean; keySet: boolean; lastSuccess: string | null; lastFailure: { at: string; reason: string | null } | null; monthRuns: number; monthUsd: number }[];
  spending: {
    limits: { total: number; daily: number | null; anthropic: number | null; openai: number | null; google: number | null };
    month: { total: number; byProvider: Record<string, number>; byFeature: Record<string, number>; byDay: { day: string; usd: number }[] };
    remaining: number;
    team: { spent: number; cap: number } | null;
  };
};

const size = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);
const usd = (n: number) => (n >= 100 ? `$${Math.round(n)}` : n >= 1 ? `$${n.toFixed(2)}` : `$${n.toFixed(n === 0 ? 0 : 3)}`);
const secs = (ms: number) => (ms >= 10_000 ? `${Math.round(ms / 1000)} s` : `${(ms / 1000).toFixed(1)} s`);
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const STATE: Record<AiView["features"][number]["state"], { label: string; tone: "good" | "neutral" | "warn" }> = {
  local: { label: "Local", tone: "good" },
  approved: { label: "Local-approved", tone: "neutral" },
  cloud: { label: "Cloud-backed", tone: "warn" },
};
const LIMITS: { key: keyof AiView["spending"]["limits"]; label: string; hint: string }[] = [
  { key: "total", label: "All cloud AI, a month", hint: "Shared by every Mac in the team; own-key runs count too. 0 keeps AI local." },
  { key: "daily", label: "A day", hint: "Empty for no daily limit." },
  { key: "anthropic", label: "Anthropic (Claude), a month", hint: "Empty: only the total applies." },
  { key: "openai", label: "OpenAI, a month", hint: "Empty: only the total applies." },
  { key: "google", label: "Google Gemini, a month", hint: "Empty: only the total applies." },
];

export function LocalAiSection({ ai, canManage, save }: { ai: AiView; canManage: boolean; save: (body: object, what: string) => Promise<void> }) {
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (body: object, what: string) => {
    setBusy(what);
    try {
      await save(body, what);
    } finally {
      setBusy(null);
    }
  };
  const moveTo = (i: number, j: number) => {
    const order = [...ai.chain.order];
    const [p] = order.splice(i, 1);
    order.splice(j, 0, p!);
    void run({ chain: { ...ai.chain, order } }, `move:${p}`);
  };
  const local = ai.features.filter((f) => f.state === "local").length;
  const spent = ai.spending.team?.spent ?? ai.spending.month.total;
  const cap = ai.spending.limits.total;

  return (
    <div className="flex flex-col divide-y divide-line" aria-label="Local AI for the AI features">
      <section className="flex flex-col gap-2 px-4 py-3" aria-labelledby="ai-cloud-only">
        <h3 id="ai-cloud-only" className="text-ui font-medium text-fg">
          Use cloud only when needed
        </h3>
        <p className="tnum text-meta text-fg-2">
          {local} of {ai.features.length} AI features run on this Mac. This month {ai.summary.localRuns} runs were local and {ai.summary.cloudRuns} went to the cloud
          {ai.summary.localRuns + ai.summary.cloudRuns ? ` (${Math.round(ai.summary.localShare * 100)}% local)` : ""}; local runs saved about {usd(ai.summary.savedUsd)}.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <Segmented
            aria-label="Which local model each feature uses"
            options={ai.modes.map((m) => ({ value: m.mode, label: m.label }))}
            value={ai.mode}
            disabled={!canManage || busy === "mode"}
            onValueChange={(mode) => void run({ mode }, "mode")}
          />
          <span className="text-meta text-fg-2">{ai.modes.find((m) => m.mode === ai.mode)?.description}</span>
        </div>
      </section>

      <section className="flex flex-col gap-2 px-4 py-3" aria-labelledby="ai-features">
        <h3 id="ai-features" className="text-ui font-medium text-fg">
          Features and their quality check
        </h3>
        <p className="text-meta text-fg-2">
          Each feature was tested on labelled examples against {ai.gate.baseline === "fixture" ? "hand-written reference answers" : "cloud answers"}
          {ai.gate.machine ? ` on ${ai.gate.machine}` : ""}
          {ai.gate.generatedAt ? ` (${ai.gate.generatedAt})` : " (not run yet)"}. It passes at {Math.round(ai.gate.bar.passRate * 100)}% of checks and a score of {ai.gate.bar.score} within its speed budget.
        </p>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[40rem] text-left text-meta">
            <thead className="text-fg-2">
              <tr>
                <th className="py-1 pr-3 font-medium">Feature</th>
                <th className="py-1 pr-3 font-medium">State</th>
                <th className="py-1 pr-3 font-medium">Model and why</th>
                <th className="py-1 pr-3 font-medium">Scores by model (score · speed · memory)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {ai.features.map((f) => (
                <tr key={f.feature} className="align-top">
                  <td className="py-2 pr-3 text-fg">
                    {f.label}
                    <span className="block text-fg-2">{f.kind === "interactive" ? "A person waits" : "In the background"}</span>
                  </td>
                  <td className="py-2 pr-3">
                    <Pill tone={STATE[f.state].tone}>{STATE[f.state].label}</Pill>
                  </td>
                  <td className="py-2 pr-3 text-fg-2">{f.why}</td>
                  <td className="tnum py-2 pr-3 text-fg-2">
                    {f.models.length
                      ? f.models.map((m) => (
                          <Tooltip key={m.name} content={m.why} className="flex">
                            <span className={`block ${m.approved ? "text-fg" : ""}`}>
                              {m.name}: {m.score.toFixed(2)} · {secs(m.totalMs)} · {m.memoryMb ? `${(m.memoryMb / 1024).toFixed(1)} GB` : size(m.bytes)}
                              {m.approved ? " (approved)" : ""}
                            </span>
                          </Tooltip>
                        ))
                      : "Not tested yet"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="flex flex-col gap-1 px-4 py-3" aria-labelledby="ai-tiers">
        <h3 id="ai-tiers" className="text-ui font-medium text-fg">
          Language models by memory
        </h3>
        <p className="text-meta text-fg-2">This Mac is in the {ai.tier.replace("gb", " GB")} tier: the largest model it may load. Features use the smallest one that passed.</p>
        <ul className="tnum flex flex-col gap-0.5 text-meta text-fg-2">
          {ai.llms.map((m) => (
            <li key={m.name}>
              <span className="text-fg">{m.label}</span> · {m.tier.replace("gb", " GB")} Macs and up · {size(m.bytes)} ·{" "}
              {m.activeParams < m.params ? `${m.params}B, ${m.activeParams}B active` : `${m.params}B`}
              {m.installed ? " · downloaded" : m.withinTier ? "" : " · too large for this Mac"}
            </li>
          ))}
        </ul>
      </section>

      <section className="flex flex-col gap-2 px-4 py-3" aria-labelledby="ai-chain">
        <h3 id="ai-chain" className="text-ui font-medium text-fg">
          Cloud fallback order
        </h3>
        <p className="text-meta text-fg-2">When a feature can&apos;t run locally, these are tried in order. A provider is skipped without a key, when switched off, over its limit, or when it fails to answer; a refusal never moves on.</p>
        <ol className="flex flex-col divide-y divide-line">
          {ai.chain.order.map((p, i) => {
            const s = ai.providers.find((x) => x.provider === p)!;
            return (
              <li key={p} className="flex flex-wrap items-center justify-between gap-3 py-2">
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-ui font-medium text-fg">
                    {i + 1}. {s.label}
                  </span>
                  <span className="tnum text-meta text-fg-2">
                    {s.keySet ? "Key set" : "No key (Admin › API keys)"}
                    {s.lastSuccess ? ` · last answered ${when(s.lastSuccess)}` : ""}
                    {s.lastFailure ? ` · last failed ${when(s.lastFailure.at)}${s.lastFailure.reason ? ` (${s.lastFailure.reason.replace(/_/g, " ")})` : ""}` : ""} · {s.monthRuns} runs, {usd(s.monthUsd)} this month
                  </span>
                </span>
                <span className="flex items-center gap-2">
                  <Button size="sm" variant="secondary" disabled={!canManage || i === 0} pending={busy === `move:${p}`} aria-label={`Move ${s.label} up`} onClick={() => moveTo(i, i - 1)}>
                    Up
                  </Button>
                  <Button size="sm" variant="secondary" disabled={!canManage || i === ai.chain.order.length - 1} aria-label={`Move ${s.label} down`} onClick={() => moveTo(i, i + 1)}>
                    Down
                  </Button>
                  <Switch
                    checked={s.on}
                    disabled={!canManage || busy === `on:${p}`}
                    aria-label={`Use ${s.label}`}
                    onCheckedChange={(on: boolean) => void run({ chain: { ...ai.chain, off: on ? ai.chain.off.filter((x) => x !== p) : [...ai.chain.off, p] } }, `on:${p}`)}
                  />
                </span>
              </li>
            );
          })}
        </ol>
      </section>

      <section className="flex flex-col gap-2 px-4 py-3" aria-labelledby="ai-spend">
        <h3 id="ai-spend" className="text-ui font-medium text-fg">
          Cloud AI spending
        </h3>
        <p className="tnum text-meta text-fg-2">
          {usd(spent)} of {usd(cap)} spent this month{ai.spending.team ? " by the team" : " on this Mac"}, {usd(ai.spending.remaining)} left. Owners and Admins are told at 80% and 100%.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          {LIMITS.map((l) => (
            <LimitField key={l.key} label={l.label} hint={l.hint} value={ai.spending.limits[l.key]} optional={l.key !== "total"} disabled={!canManage} onSave={(v) => run({ limits: { [l.key]: v } }, `limit:${l.key}`)} />
          ))}
        </div>
        <SpendBreakdown month={ai.spending.month} />
      </section>

      <section className="flex flex-col gap-1 px-4 py-3" aria-labelledby="ai-fallbacks">
        <h3 id="ai-fallbacks" className="text-ui font-medium text-fg">
          Cloud fallbacks
        </h3>
        {ai.fallbacks.length ? (
          <ul className="flex flex-col gap-0.5 text-meta text-fg-2">
            {ai.fallbacks.slice(0, 20).map((f, i) => (
              <li key={`${f.at}-${i}`} className="tnum">
                {when(f.at)} · {ai.features.find((x) => x.feature === f.feature)?.label ?? f.feature}: {f.label}
                {f.tier ? ` (${f.tier.replace("gb", " GB")} Mac)` : ""}
                {f.detail ? `, ${f.detail}` : ""}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-meta text-fg-2">No AI run has needed the cloud yet.</p>
        )}
      </section>
    </div>
  );
}

function LimitField({ label, hint, value, optional, disabled, onSave }: { label: string; hint: string; value: number | null; optional: boolean; disabled: boolean; onSave: (v: number | null) => Promise<void> }) {
  const [draft, setDraft] = useState<number | null>(value);
  // Autosaves a moment after the last change.
  useEffect(() => {
    if (draft === value || (!optional && draft === null)) return;
    const t = setTimeout(() => void onSave(draft), 800);
    return () => clearTimeout(t);
  }, [draft, value, optional, onSave]);
  return (
    <label className="flex flex-col gap-1">
      <span className="text-meta font-medium text-fg">{label}, dollars</span>
      <NumberInput
        value={draft}
        min={0}
        max={100_000}
        step="any"
        disabled={disabled}
        aria-label={`${label} in dollars`}
        onValueChange={(v) => setDraft(v)}
      />
      <span className="text-meta text-fg-2">{hint}</span>
    </label>
  );
}

function SpendBreakdown({ month }: { month: AiView["spending"]["month"] }) {
  const rows = (o: Record<string, number>) =>
    Object.entries(o)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k.replace(/_/g, " ")} ${usd(v)}`)
      .join(" · ");
  if (!month.total) return <p className="text-meta text-fg-2">No cloud AI spending this month.</p>;
  const max = Math.max(...month.byDay.map((d) => d.usd), 0.0001);
  return (
    <div className="flex flex-col gap-1 text-meta text-fg-2">
      <p className="tnum">By provider: {rows(month.byProvider)}</p>
      <p className="tnum">By feature: {rows(month.byFeature)}</p>
      <div className="flex h-12 items-end gap-0.5" role="img" aria-label={`Spend by day: ${month.byDay.map((d) => `${d.day} ${usd(d.usd)}`).join(", ")}`}>
        {month.byDay.map((d) => (
          <Tooltip key={d.day} content={`${d.day}: ${usd(d.usd)}`} className="flex h-full items-end">
            <span className="w-2 rounded-sm bg-accent" style={{ height: `${Math.max(4, (100 * d.usd) / max)}%` }} />
          </Tooltip>
        ))}
      </div>
    </div>
  );
}
