"use client";

import { useActionState } from "react";
import type { FormState } from "@/app/actions";
import { explainPlanAction, howToAction, strategistBriefAction, summariseThemesAction } from "@/app/ai-actions";
import { Button, ErrorText } from "@/components/ui";
import { IconSpark } from "@/components/icons";
import { AI_FEATURES, type AiFeature } from "@/lib/ai-features";
import { PendingProgress } from "@/components/progress";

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
  const [state, action, pending] = useActionState<FormState, FormData>(ACTIONS[feature], undefined);
  const text = label ?? AI_FEATURES[feature].label;
  if (mode === "off") return <AiComingSoon />;
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="slug" value={slug} />
      {Object.entries(fields).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <Button type="submit" size="sm" variant={variant} disabled={pending}>
        <IconSpark /> {pending ? pendingLabel : text}
      </Button>
      <span className="text-xs text-fg-3">{costLabel(feature, mode)}</span>
      {pending ? (
        <div className="basis-full sm:max-w-sm">
          <PendingProgress pending stages={AI_STAGES[feature].stages} expectedMs={AI_STAGES[feature].ms} title={text} />
        </div>
      ) : null}
      {state?.error ? <ErrorText>{state.error}</ErrorText> : null}
    </form>
  );
}

export function AiComingSoon() {
  return (
    <p className="inline-flex items-center gap-1.5 text-xs text-fg-3">
      <IconSpark /> AI help is coming soon.
    </p>
  );
}
