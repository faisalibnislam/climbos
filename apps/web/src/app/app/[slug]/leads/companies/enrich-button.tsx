"use client";

import { useActionState } from "react";
import { enrichCompany } from "@/app/leads-actions";
import { rescoreAll } from "@/app/leads-enrich-actions";
import { Button } from "@/components/ui";
import { IconSpark } from "@/components/icons";
import { useJobForm, type JobFormState } from "@/lib/use-job-form";
import { JobProgressPanel, PendingProgress } from "@/components/progress";
import { JOB_STAGES } from "@/lib/job-stages";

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
  const [state, action, pending] = useActionState<JobFormState, FormData>(
    enrichCompany,
    undefined,
  );
  const { waiting, ok, error, job } = useJobForm(state);
  const busy = pending || waiting;
  return (
    <div
      className={`flex flex-col gap-2 ${compact ? "items-end" : "w-full items-end sm:w-auto"}`}
    >
      <form
        action={action}
        className={`flex items-center gap-2 ${compact ? "justify-end" : "flex-wrap"}`}
      >
        <input type="hidden" name="slug" value={slug} />
        <input type="hidden" name="id" value={id} />
        {error ? (
          <span role="alert" className="text-xs text-red">
            {error}
          </span>
        ) : busy ? null : ok && !compact ? (
          <span role="status" className="text-xs text-sage">
            {ok}
          </span>
        ) : null}
        <Button size={size} variant={variant} type="submit" disabled={busy}>
          <IconSpark /> {busy ? "Enriching…" : label}
        </Button>
      </form>
      {waiting && !compact ? (
        <div className="w-full sm:w-96">
          <JobProgressPanel
            job={job}
            title="Finding people and emails"
            stages={JOB_STAGES.enrich_company}
          />
        </div>
      ) : pending && !compact && !state?.requestId ? (
        <div className="w-full sm:w-96">
          <PendingProgress pending stages={JOB_STAGES.enrich_company} expectedMs={25_000} title="Finding people and emails" />
        </div>
      ) : null}
    </div>
  );
}

/** "Re-score all": follows the background job, then refreshes the scores. */
export function RescoreButton({ slug }: { slug: string }) {
  const [state, action, pending] = useActionState<JobFormState, FormData>(
    rescoreAll,
    undefined,
  );
  const { waiting, ok, error, job } = useJobForm(state);
  const busy = pending || waiting;
  return (
    <div className="flex flex-col gap-2">
      <form
        action={action}
        className="flex flex-wrap items-center gap-2 text-xs text-fg-3"
      >
        <input type="hidden" name="slug" value={slug} />
        Scores use your targets on the Scoring page.
        <button
          type="submit"
          disabled={busy}
          className="underline hover:text-fg disabled:no-underline disabled:opacity-60"
        >
          {busy ? "Re-scoring…" : "Re-score all"}
        </button>
        {error ? (
          <span role="alert" className="text-red">
            {error}
          </span>
        ) : ok && !busy ? (
          <span role="status" className="text-sage">
            {ok}
          </span>
        ) : null}
      </form>
      {waiting ? (
        <div className="max-w-md">
          <JobProgressPanel
            job={job}
            title="Re-scoring companies"
            stages={JOB_STAGES.rescore_companies}
            compact
          />
        </div>
      ) : null}
    </div>
  );
}
