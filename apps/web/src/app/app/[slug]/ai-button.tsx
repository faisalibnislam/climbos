"use client";

import type { FormState } from "@/app/actions";
import { explainPlanAction, howToAction, strategistBriefAction, summariseThemesAction } from "@/app/ai-actions";
import { FormMessage, useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { IconSpark } from "@/components/icons";
import { AI_FEATURES, type AiFeature } from "@/lib/ai-features";
import { PendingProgress } from "@/components/progress";
import { BILLING_HIDDEN } from "@/lib/billing-hidden";

// What each AI feature does while the page waits, and roughly how long it takes.
const AI_STAGES: Record<ButtonFeature, { stages: string[]; ms: number }> = {
  plan_explain: { stages: ["Reading your plan", "Writing plain explanations", "Checking every sentence against your audit"], ms: 15_000 },
  plan_howto: { stages: ["Reading this task", "Writing the steps", "Checking each step"], ms: 10_000 },
  insights_themes: { stages: ["Reading your customers' feedback", "Grouping it into themes", "Checking the summary"], ms: 12_000 },
  strategist_brief: { stages: ["Gathering this week's numbers", "Choosing what matters most", "Writing your brief"], ms: 20_000 },
};

const ACTIONS = {
  plan_explain: explainPlanAction,
  plan_howto: howToAction,
  insights_themes: summariseThemesAction,
  strategist_brief: strategistBriefAction,
} satisfies Partial<Record<AiFeature, (s: FormState, fd: FormData) => Promise<FormState>>>;

/** The features that run from a plain button (Ask climbOS has its own form). */
type ButtonFeature = keyof typeof ACTIONS;

export type AiMode = "own" | "included" | "off";

/** What a run costs, shown before it runs. */
export function costLabel(feature: AiFeature, mode: AiMode): string {
  // The Mac app shows no prices (lib/billing-hidden.ts); credits still gate the run.
  if (BILLING_HIDDEN) return mode === "own" ? "Uses your own AI key" : "";
  if (mode === "own") return "Uses your own AI key · no credits";
  const n = AI_FEATURES[feature].credits;
  return `${n} ${n === 1 ? "credit" : "credits"}`;
}

/**
 * A button that runs one AI feature. It shows the credit cost before
 * running. While AI isn't available it shows one quiet note instead of a dead button.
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
  feature: ButtonFeature;
  mode: AiMode;
  fields?: Record<string, string>;
  label?: string;
  pendingLabel?: string;
  variant?: "primary" | "secondary";
}) {
  const { state, pending, form } = useActionForm<FormState>(ACTIONS[feature]);
  const text = label ?? AI_FEATURES[feature].label;
  if (mode === "off") return <AiComingSoon />;
  return (
    <form {...form} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="slug" value={slug} />
      {Object.entries(fields).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <SubmitButton size="sm" variant={variant} icon={<IconSpark />} pendingLabel={pendingLabel}>
        {text}
      </SubmitButton>
      {costLabel(feature, mode) ? <span className="text-xs text-fg-2">{costLabel(feature, mode)}</span> : null}
      {pending ? (
        <div className="basis-full sm:max-w-sm">
          <PendingProgress pending stages={AI_STAGES[feature].stages} expectedMs={AI_STAGES[feature].ms} title={text} />
        </div>
      ) : null}
      <FormMessage state={state?.error ? state : undefined} />
    </form>
  );
}

export function AiComingSoon() {
  return (
    <p className="inline-flex items-center gap-1.5 text-xs text-fg-2">
      <IconSpark /> AI help is coming soon.
    </p>
  );
}
