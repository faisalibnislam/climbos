"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { runAudit, type AuditState } from "@/app/audit-actions";
import { FormMessage, useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { inputClass } from "@/components/ui";
import { IconSpark } from "@/components/icons";
import { useJobRequest } from "@/lib/use-job-request";

export function RunAuditForm({ slug, defaultUrl }: { slug: string; defaultUrl: string }) {
  const router = useRouter();
  const { state, pending: submitting, form } = useActionForm<AuditState>(runAudit);
  // With the worker on, the action returns a job request; follow it, then show the results.
  const job = useJobRequest(state?.requestId);
  const finished = job.state === "done" || job.state === "failed";
  useEffect(() => {
    if (finished) router.refresh();
  }, [finished, router]);
  const pending = submitting || job.state === "waiting";
  const error = state?.error ?? (job.state === "failed" ? "The audit didn't finish. The site may be blocking crawlers or responding slowly. Please try again." : null);

  return (
    <form {...form} className="flex w-full max-w-md flex-col gap-1.5 sm:w-auto">
      <input type="hidden" name="slug" value={slug} />
      <div className="flex gap-2">
        <input name="url" defaultValue={defaultUrl.replace(/^https?:\/\//, "")} placeholder="yourwebsite.com" required className={`${inputClass} sm:w-64`} />
        <SubmitButton pending={pending} icon={<IconSpark />} pendingLabel="Auditing…">
          Run audit
        </SubmitButton>
      </div>
      {pending ? (
        <p className="text-xs text-fg-2">
          Checking pages and speed. This takes about a minute
          {job.state === "waiting" ? "; you can leave this page and we'll notify you." : "."}
        </p>
      ) : null}
      <FormMessage state={error ? { error } : null} />
    </form>
  );
}
