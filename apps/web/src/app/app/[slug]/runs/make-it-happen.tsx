"use client";

import { useActionState } from "react";
import { makeItHappen } from "@/app/run-actions";
import type { FormState } from "@/app/actions";
import { IconSpark } from "@/components/icons";
import { PendingProgress } from "@/components/progress";

const PLAN_STAGES = ["Reading your business profile and leads", "Choosing what to search and who to contact", "Working out the numbers"];

/** The primary "Make it happen" button: plans a run and opens the run screen. */
export function MakeItHappenButton({ slug, rec, label = "Make it happen", size = "md" }: { slug: string; rec: string; label?: string; size?: "sm" | "md" }) {
  const [state, action, pending] = useActionState<FormState, FormData>(makeItHappen, undefined);
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="rec" value={rec} />
      <button
        type="submit"
        disabled={pending}
        className={`inline-flex items-center gap-1.5 rounded-[8px] bg-lime font-medium text-lime-ink shadow-xs hover:bg-lime-hover disabled:opacity-60 ${size === "sm" ? "h-7 px-2.5 text-xs" : "h-8 px-3 text-[13px]"}`}
      >
        <IconSpark /> {pending ? "Planning…" : label}
      </button>
      {pending ? <PendingProgress pending stages={PLAN_STAGES} expectedMs={8_000} title="Planning it with your numbers" /> : null}
      {state?.error ? (
        <p role="alert" className="text-xs text-red">
          {state.error}
        </p>
      ) : null}
    </form>
  );
}
