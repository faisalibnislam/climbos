"use client";

// Buying-signal settings: how much each kind of signal counts, which kinds
// climbOS watches for, and the words for what you sell.

import { useState } from "react";
import { saveIntentSettings } from "@/app/intent-actions";
import type { FormState } from "@/app/actions";
import { FormMessage, useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Field, Slider, Switch, inputClass } from "@/components/ui";
import { KIND_HELP, KIND_LABEL, SIGNAL_KINDS, WATCHABLE_KINDS, type SignalKind } from "@climbos/leads/intent";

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

export function IntentSettingsForm({ slug, values, canEdit }: { slug: string; values: IntentSettingsValues; canEdit: boolean }) {
  const { state, form } = useActionForm<FormState>(saveIntentSettings);
  const [weights, setWeights] = useState(values.weights);
  return (
    <form {...form} className="flex max-w-xl flex-col gap-4">
      <input type="hidden" name="slug" value={slug} />
      <fieldset className="flex flex-col gap-3" disabled={!canEdit}>
        <legend className="mb-1 text-[13px] font-medium">How much each signal counts</legend>
        {SIGNAL_KINDS.map((k) => (
          <div key={k} className="grid grid-cols-[minmax(0,1fr)_120px_36px] items-center gap-3">
            <div className="min-w-0">
              <p className="text-[13px]" id={`w-${k}`}>{KIND_LABEL[k]}</p>
              <p className="truncate text-xs text-fg-2">{KIND_HELP[k]} {values.origin[k] !== "default" ? `· ${ORIGIN_TEXT[values.origin[k]]}` : ""}</p>
            </div>
            <Slider name={`weight_${k}`} min={0} max={100} step={5} defaultValue={values.weights[k]} onValueChange={(v) => setWeights((w) => ({ ...w, [k]: v }))} aria-labelledby={`w-${k}`} disabled={!canEdit} />
            <span className="tnum text-right text-xs text-fg-2">{weights[k]}</span>
          </div>
        ))}
      </fieldset>
      <fieldset className="flex flex-col gap-2.5" disabled={!canEdit}>
        <legend className="mb-1 text-[13px] font-medium">What climbOS watches for</legend>
        {WATCHABLE_KINDS.map((k) => (
          <Switch key={k} name={`watch_${k}`} defaultChecked={values.watch[k]} label={KIND_LABEL[k]} description={KIND_HELP[k]} disabled={!canEdit} />
        ))}
      </fieldset>
      <Field label="Words for what you sell (optional)" hint="Comma separated, for example: payroll, bookkeeping. Job posts and headlines that mention them count as a sign of need, with the offerings in your business profile.">
        <input name="keywords" defaultValue={values.keywords} className={inputClass} disabled={!canEdit} />
      </Field>
      <Switch
        name="ai_match"
        defaultChecked={values.aiMatch}
        disabled={!canEdit}
        label="Suggest a likely need with AI"
        description="For your hottest companies, AI names the offering that fits and cites the evidence. 1 credit each, within a weekly limit."
      />
      {canEdit ? (
        <div className="flex items-center gap-3">
          <SubmitButton>Save and update scores</SubmitButton>
          <FormMessage state={state} />
        </div>
      ) : null}
    </form>
  );
}
