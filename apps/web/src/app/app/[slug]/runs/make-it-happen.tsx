"use client";

import { makeItHappen } from "@/app/run-actions";
import type { FormState } from "@/app/actions";
import { FormMessage, useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { IconSpark } from "@/components/icons";
import { PendingProgress } from "@/components/progress";

const PLAN_STAGES = ["Reading your business profile and leads", "Choosing what to search and who to contact", "Working out the numbers"];

/** The primary "Make it happen" button: plans a run and opens the run screen. */
export function MakeItHappenButton({ slug, rec, label = "Make it happen", size = "md" }: { slug: string; rec: string; label?: string; size?: "sm" | "md" }) {
  const { state, pending, form } = useActionForm<FormState>(makeItHappen);
  return (
    <form {...form} className="flex flex-col gap-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="rec" value={rec} />
      <SubmitButton size={size} icon={<IconSpark />} className="self-start">
        {label}
      </SubmitButton>
      {pending ? <PendingProgress pending stages={PLAN_STAGES} expectedMs={8_000} title="Planning it with your numbers" /> : null}
      <FormMessage state={state?.error ? { error: state.error } : null} />
    </form>
  );
}
