"use client";

import { useActionState } from "react";
import type { FormState } from "@/app/actions";
import { explainPlanAction, howToAction, strategistBriefAction, summariseThemesAction } from "@/app/ai-actions";
import { Button, ErrorText } from "@/components/ui";
import { IconSpark } from "@/components/icons";
import { AI_FEATURES, type AiFeature } from "@/lib/ai-features";

const ACTIONS: Record<AiFeature, (s: FormState, fd: FormData) => Promise<FormState>> = {
  plan_explain: explainPlanAction,
  plan_howto: howToAction,
  insights_themes: summariseThemesAction,
  strategist_brief: strategistBriefAction,
};

export type AiMode = "own" | "included" | "off";

/** What a run costs, shown before it runs. */
export function costLabel(feature: AiFeature, mode: AiMode): string {
  if (mode === "own") return "Uses your own AI key · no credits";
  const n = AI_FEATURES[feature].credits;
  return `${n} ${n === 1 ? "credit" : "credits"}`;
}

/**
 * A button that runs one AI feature. It shows the credit cost before
 * running, and a clear "AI is off" state when no key is available.
 */
export function AiButton({
  slug,
  feature,
  mode,
  fields = {},
  label,
  pendingLabel = "Working…",
  variant = "secondary",
}: {
  slug: string;
  feature: AiFeature;
  mode: AiMode;
  fields?: Record<string, string>;
  label?: string;
  pendingLabel?: string;
  variant?: "primary" | "secondary";
}) {
  const [state, action, pending] = useActionState<FormState, FormData>(ACTIONS[feature], undefined);
  const text = label ?? AI_FEATURES[feature].label;
  if (mode === "off") {
    return (
      <span className="inline-flex items-center gap-2 text-xs text-fg-3" title="climbOS has no AI key set up yet, and this workspace has no key of its own. An owner can add one in the business profile.">
        <Button type="button" size="sm" variant="secondary" disabled aria-disabled="true"><IconSpark /> {text}</Button>
        AI is off
      </span>
    );
  }
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="slug" value={slug} />
      {Object.entries(fields).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <Button type="submit" size="sm" variant={variant} disabled={pending}>
        <IconSpark /> {pending ? pendingLabel : text}
      </Button>
      <span className="text-xs text-fg-3">{costLabel(feature, mode)}</span>
      {state?.error ? <ErrorText>{state.error}</ErrorText> : null}
    </form>
  );
}
