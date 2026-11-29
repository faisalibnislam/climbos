"use client";

import { useActionState } from "react";
import { enrichCompany } from "@/app/leads-actions";
import { rescoreAll } from "@/app/leads-enrich-actions";
import { Button } from "@/components/ui";
import { IconSpark } from "@/components/icons";
import { useJobForm, type JobFormState } from "@/lib/use-job-form";

/**
 * Enrich one company. With the worker on, the button follows the background
 * job and refreshes the page when it ends, so new people and details appear
 * without a reload; errors (such as the hourly job limit) are shown.
 */
export function EnrichButton({
  slug,
  id,
  label,
  variant = "secondary",
  size = "md",
  compact = false,
}: {
  slug: string;
  id: string;
  label: string;
  variant?: "primary" | "secondary";
  size?: "sm" | "md";
  compact?: boolean;
}) {
  const [state, action, pending] = useActionState<JobFormState, FormData>(enrichCompany, undefined);
  const { waiting, ok, error } = useJobForm(state);
  const busy = pending || waiting;
  return (
    <form action={action} className={`flex items-center gap-2 ${compact ? "justify-end" : "flex-wrap"}`}>
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="id" value={id} />
      {error ? (
        <span role="alert" className="text-xs text-red">{error}</span>
      ) : busy ? (
        compact ? null : <span role="status" className="text-xs text-fg-3">Reading their website. This takes up to a minute.</span>
      ) : ok && !compact ? (
        <span role="status" className="text-xs text-sage">{ok}</span>
      ) : null}
      <Button size={size} variant={variant} type="submit" disabled={busy}>
        <IconSpark /> {busy ? "Enriching…" : label}
      </Button>
    </form>
  );
}

/** "Re-score all": follows the background job, then refreshes the scores. */
export function RescoreButton({ slug }: { slug: string }) {
  const [state, action, pending] = useActionState<JobFormState, FormData>(rescoreAll, undefined);
  const { waiting, ok, error } = useJobForm(state);
  const busy = pending || waiting;
  return (
    <form action={action} className="flex flex-wrap items-center gap-2 text-xs text-fg-3">
      <input type="hidden" name="slug" value={slug} />
      Scores use your targets on the Scoring page.
      <button type="submit" disabled={busy} className="underline hover:text-fg disabled:no-underline disabled:opacity-60">
        {busy ? "Re-scoring…" : "Re-score all"}
      </button>
      {error ? <span role="alert" className="text-red">{error}</span> : ok && !busy ? <span role="status" className="text-sage">{ok}</span> : null}
    </form>
  );
}
