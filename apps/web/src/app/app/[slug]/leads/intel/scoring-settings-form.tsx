"use client";

// Leads › Scoring › Opportunity scoring: the four weights (adding up to 100),
// the decay profiles (a default and optional ones per signal kind), the
// intent band thresholds and whether AI may explain the top opportunities.
// Saves itself; a change that can't be saved yet (weights not adding up to
// 100, a profile that rises) waits with the reason shown. Only the Owner and
// Admins can change it; Members see it read-only.

import { useState } from "react";
import { saveIntelligenceSettings } from "@/app/intel-actions";
import { SaveStatus, useAutosave } from "@/components/autosave";
import { Button, NumberInput, Select, Switch } from "@/components/ui";
import { DECAY_BUCKET_LABELS, DEFAULT_DECAY, isProfile } from "@climbos/leads/intel";
import { KIND_LABEL, SIGNAL_KINDS, isSignalKind } from "@/lib/intent";
import { BILLING_HIDDEN } from "@/lib/billing-hidden";

export type ScoringValues = {
  weights: { fit: number; intent: number; signal: number; timing: number };
  /** "default" plus any per-kind overrides. */
  profiles: Record<string, number[]>;
  bands: { very_high: number; high: number; medium: number; low: number };
  opportunityAi: boolean;
};

const PARTS = [
  { key: "fit", label: "Fit", help: "Who you sell to" },
  { key: "intent", label: "Intent", help: "Interest in what you sell" },
  { key: "signal", label: "Signal", help: "Buying signals" },
  { key: "timing", label: "Timing", help: "How fresh the evidence is" },
] as const;
const BANDS = [
  { key: "very_high", label: "Very High from" },
  { key: "high", label: "High from" },
  { key: "medium", label: "Medium from" },
  { key: "low", label: "Low from" },
] as const;

export const weightTotal = (w: ScoringValues["weights"]) => w.fit + w.intent + w.signal + w.timing;

/** Why the values can't be saved yet, or null. */
export function scoringProblem(v: ScoringValues): string | null {
  if (weightTotal(v.weights) !== 100) return `The four weights add up to ${weightTotal(v.weights)}; they must add up to 100.`;
  for (const [k, p] of Object.entries(v.profiles)) if (!isProfile(p)) return `${k === "default" ? "The default" : `The ${isSignalKind(k) ? KIND_LABEL[k] : k}`} profile must go from 100 down to 0 and never rise.`;
  const b = v.bands;
  if (!(b.very_high > b.high && b.high > b.medium && b.medium > b.low && b.low >= 1 && b.very_high <= 100)) return "Bands must go down from Very High to Low, between 1 and 100.";
  return null;
}

function toForm(slug: string, v: ScoringValues): FormData {
  const fd = new FormData();
  fd.set("slug", slug);
  for (const p of PARTS) fd.set(`w_${p.key}`, String(v.weights[p.key]));
  for (const [k, prof] of Object.entries(v.profiles)) prof.forEach((x, i) => fd.set(`decay_${k}_${i}`, String(x)));
  for (const b of BANDS) fd.set(`band_${b.key}`, String(v.bands[b.key]));
  if (v.opportunityAi) fd.set("opportunity_ai", "on");
  return fd;
}

function ProfileRow({ label, values, onChange, disabled, onRemove }: { label: string; values: number[]; onChange: (v: number[]) => void; disabled: boolean; onRemove?: () => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-ui">{label}</p>
        {onRemove && !disabled ? (
          <Button type="button" variant="ghost" size="sm" onClick={onRemove}>
            Remove
          </Button>
        ) : null}
      </div>
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
        {DECAY_BUCKET_LABELS.map((b, i) => (
          <label key={b} className="flex flex-col gap-1 text-meta text-fg-2">
            {b}
            <NumberInput min={0} max={100} step={5} value={values[i] ?? 0} disabled={disabled} aria-label={`${label}, ${b}, percent`} onValueChange={(n) => onChange(values.map((x, j) => (j === i ? (n ?? 0) : x)))} />
          </label>
        ))}
      </div>
    </div>
  );
}

export function ScoringSettingsForm({ slug, values, canAdmin }: { slug: string; values: ScoringValues; canAdmin: boolean }) {
  const [v, setV] = useState<ScoringValues>(values);
  const auto = useAutosave<string>({
    initial: JSON.stringify(values),
    delay: 900,
    validate: (json) => scoringProblem(JSON.parse(json) as ScoringValues),
    save: async (json) => {
      const r = await saveIntelligenceSettings(undefined, toForm(slug, JSON.parse(json) as ScoringValues));
      return r?.error ? { error: r.error } : { ok: true };
    },
  });
  const update = (next: ScoringValues, now = false) => {
    setV(next);
    if (now) void auto.commit(JSON.stringify(next));
    else auto.change(JSON.stringify(next));
  };
  const total = weightTotal(v.weights);
  const overrides = Object.keys(v.profiles).filter((k) => k !== "default");
  const free = SIGNAL_KINDS.filter((k) => !overrides.includes(k));
  const disabled = !canAdmin;
  const problem = auto.state.status === "invalid" ? auto.state.message : null;

  return (
    <div className="flex max-w-2xl flex-col gap-5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-meta text-fg-2">{canAdmin ? "Changes save themselves and rescore every company on the next refresh." : "Only the Owner and Admins can change scoring."}</p>
        {canAdmin ? <SaveStatus state={auto.state} onRetry={() => void auto.retry()} /> : null}
      </div>
      {problem ? (
        <p role="alert" className="rounded-chip bg-amber-soft px-3 py-2 text-meta text-amber">
          {problem}
        </p>
      ) : null}

      <fieldset className="flex flex-col gap-2" disabled={disabled}>
        <legend className="mb-1 flex w-full items-baseline justify-between gap-2 text-ui font-medium">
          <span>Opportunity score weights</span>
          <span data-testid="weight-total" className={`tnum text-meta ${total === 100 ? "text-fg-2" : "text-amber"}`}>
            Total {total} of 100
          </span>
        </legend>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {PARTS.map((p) => (
            <label key={p.key} className="flex flex-col gap-1 text-ui">
              {p.label}
              <NumberInput min={0} max={100} step={5} value={v.weights[p.key]} disabled={disabled} aria-label={`${p.label} weight`} onValueChange={(n) => update({ ...v, weights: { ...v.weights, [p.key]: n ?? 0 } })} />
              <span className="text-meta text-fg-2">{p.help}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="border-t border-line" />
      <fieldset className="flex flex-col gap-4" disabled={disabled}>
        <legend className="mb-1 text-ui font-medium">How fast evidence fades</legend>
        <ProfileRow label="Every signal (default)" values={v.profiles.default ?? [...DEFAULT_DECAY]} disabled={disabled} onChange={(p) => update({ ...v, profiles: { ...v.profiles, default: p } })} />
        {overrides.map((k) => (
          <ProfileRow
            key={k}
            label={isSignalKind(k) ? KIND_LABEL[k] : k}
            values={v.profiles[k]!}
            disabled={disabled}
            onChange={(p) => update({ ...v, profiles: { ...v.profiles, [k]: p } })}
            onRemove={() => {
              const { [k]: _gone, ...rest } = v.profiles;
              update({ ...v, profiles: rest }, true);
            }}
          />
        ))}
        {canAdmin && free.length ? (
          <Select
            className="w-64"
            aria-label="Add a profile for one kind of signal"
            placeholder="Add a profile for one kind…"
            value=""
            options={free.map((k) => ({ value: k, label: KIND_LABEL[k] }))}
            onValueChange={(k) => update({ ...v, profiles: { ...v.profiles, [k]: [...(v.profiles.default ?? DEFAULT_DECAY)] } }, true)}
          />
        ) : null}
      </fieldset>

      <div className="border-t border-line" />
      <fieldset className="flex flex-col gap-2" disabled={disabled}>
        <legend className="mb-1 text-ui font-medium">Intent bands</legend>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {BANDS.map((b) => (
            <label key={b.key} className="flex flex-col gap-1 text-ui">
              {b.label}
              <NumberInput min={1} max={100} value={v.bands[b.key]} disabled={disabled} aria-label={`${b.label} score`} onValueChange={(n) => update({ ...v, bands: { ...v.bands, [b.key]: n ?? 0 } })} />
            </label>
          ))}
        </div>
        <p className="text-meta text-fg-2">Below Low is Very Low.</p>
      </fieldset>

      <Switch
        checked={v.opportunityAi}
        disabled={disabled}
        onCheckedChange={(on) => update({ ...v, opportunityAi: on }, true)}
        label="Explain the top opportunities with AI"
        description={`A cloud AI run writes each explanation from the evidence, citing it. ${BILLING_HIDDEN ? "Within" : "1 credit each, within"} a weekly limit.`}
      />
    </div>
  );
}
