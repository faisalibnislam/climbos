"use client";

// Buying-signal settings: how much each kind of signal counts, which kinds
// climbOS watches for, and the words for what you sell.

import { useState } from "react";
import { saveIntentSettings } from "@/app/intent-actions";
import { SaveStatus, useAutosave } from "@/components/autosave";
import { Field, Slider, Switch, inputClass } from "@/components/ui";
import { KIND_HELP, KIND_LABEL, SIGNAL_KINDS, WATCHABLE_KINDS, type SignalKind } from "@climbos/leads/intent";
import { BILLING_HIDDEN } from "@/lib/billing-hidden";

export type IntentSettingsValues = {
  /** The weight in force per kind, 0..100. */
  weights: Record<SignalKind, number>;
  /** Where each weight comes from. */
  origin: Record<SignalKind, "default" | "learned" | "yours">;
  watch: Record<SignalKind, boolean>;
  keywords: string;
  aiMatch: boolean;
};

const ORIGIN_TEXT = { default: "Default", learned: "Learned from your deals", yours: "Your setting" } as const;

type Draft = { weights: Record<SignalKind, number>; watch: Record<SignalKind, boolean>; keywords: string; aiMatch: boolean };

/**
 * The buying-signal settings. They save themselves (a slider after you let
 * go, a switch at once, the words after a pause in typing) through the same
 * saveIntentSettings action as before, which updates the intent scores.
 */
/** Members save keywords and watched kinds; only the Owner and Admins move the weights (canChangeWeights). */
export function IntentSettingsForm({ slug, values, canEdit, canChangeWeights = true }: { slug: string; values: IntentSettingsValues; canEdit: boolean; canChangeWeights?: boolean }) {
  const initial: Draft = { weights: values.weights, watch: values.watch, keywords: values.keywords, aiMatch: values.aiMatch };
  const [d, setD] = useState<Draft>(initial);
  const auto = useAutosave<string>({
    initial: JSON.stringify(initial),
    delay: 800,
    save: async (json) => {
      const x = JSON.parse(json) as Draft;
      const fd = new FormData();
      fd.set("slug", slug);
      for (const k of SIGNAL_KINDS) fd.set(`weight_${k}`, String(x.weights[k]));
      for (const k of WATCHABLE_KINDS) if (x.watch[k]) fd.set(`watch_${k}`, "on");
      fd.set("keywords", x.keywords);
      if (x.aiMatch) fd.set("ai_match", "on");
      const r = await saveIntentSettings(undefined, fd);
      return r?.error ? { error: r.error } : { ok: true };
    },
  });
  const update = (next: Draft, now: boolean) => {
    setD(next);
    if (now) void auto.commit(JSON.stringify(next));
    else auto.change(JSON.stringify(next));
  };
  return (
    <div className="flex max-w-xl flex-col gap-5">
      <div className="flex items-center justify-end">
        <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />
      </div>
      <fieldset className="flex flex-col gap-3" disabled={!canEdit || !canChangeWeights}>
        <legend className="mb-1 text-ui font-medium">How much each signal counts</legend>
        {canEdit && !canChangeWeights ? <p className="text-meta text-fg-2">Only the Owner and Admins can change these weights.</p> : null}
        {SIGNAL_KINDS.map((k) => (
          <div key={k} className="grid grid-cols-[minmax(0,1fr)_120px_36px] items-center gap-3">
            <div className="min-w-0">
              <p className="text-ui" id={`w-${k}`}>{KIND_LABEL[k]}</p>
              <p className="truncate text-meta text-fg-2">{KIND_HELP[k]}{values.origin[k] !== "default" ? `. ${ORIGIN_TEXT[values.origin[k]]}` : ""}</p>
            </div>
            <Slider
              min={0}
              max={100}
              step={5}
              value={d.weights[k]}
              onValueChange={(v) => update({ ...d, weights: { ...d.weights, [k]: v } }, false)}
              aria-labelledby={`w-${k}`}
              disabled={!canEdit || !canChangeWeights}
            />
            <span className="tnum text-right text-meta text-fg-2">{d.weights[k]}</span>
          </div>
        ))}
      </fieldset>
      <div className="border-t border-line" />
      <fieldset className="flex flex-col gap-2.5" disabled={!canEdit}>
        <legend className="mb-1 text-ui font-medium">What climbOS watches for</legend>
        {WATCHABLE_KINDS.map((k) => (
          <Switch
            key={k}
            checked={d.watch[k]}
            onCheckedChange={(on) => update({ ...d, watch: { ...d.watch, [k]: on } }, true)}
            label={KIND_LABEL[k]}
            description={KIND_HELP[k]}
            disabled={!canEdit}
          />
        ))}
      </fieldset>
      <Field label="Words for what you sell (optional)" hint="Comma separated, like payroll, bookkeeping. Job posts and headlines that mention them count as a sign of need.">
        <input value={d.keywords} onChange={(e) => update({ ...d, keywords: e.target.value }, false)} onBlur={() => void auto.flush()} className={inputClass} disabled={!canEdit} />
      </Field>
      <Switch
        checked={d.aiMatch}
        onCheckedChange={(on) => update({ ...d, aiMatch: on }, true)}
        disabled={!canEdit}
        label="Suggest a likely need with AI"
        description={`For your hottest companies, AI names the offering that fits and cites the evidence. ${BILLING_HIDDEN ? "Within" : "1 credit each, within"} a weekly limit.`}
      />
    </div>
  );
}
