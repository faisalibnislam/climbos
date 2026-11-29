"use client";

import { useActionState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { runAudit, type AuditState } from "@/app/audit-actions";
import { Button, inputClass } from "@/components/ui";
import { IconSpark } from "@/components/icons";
import { useJobRequest } from "@/lib/use-job-request";

export function RunAuditForm({ slug, defaultUrl }: { slug: string; defaultUrl: string }) {
  const router = useRouter();
  const [state, action, submitting] = useActionState<AuditState, FormData>(runAudit, undefined);
  // With the worker on, the action returns a job request; follow it, then show the results.
  const job = useJobRequest(state?.requestId);
  const finished = job.state === "done" || job.state === "failed";
  useEffect(() => {
    if (finished) router.refresh();
  }, [finished, router]);
  const pending = submitting || job.state === "waiting";
  const error = state?.error ?? (job.state === "failed" ? "The audit didn't finish. The site may be blocking crawlers or responding slowly. Please try again." : null);

  return (
    <form action={action} className="flex w-full max-w-md flex-col gap-1.5 sm:w-auto">
      <input type="hidden" name="slug" value={slug} />
      <div className="flex gap-2">
        <input name="url" defaultValue={defaultUrl.replace(/^https?:\/\//, "")} placeholder="yourwebsite.com" required className={`${inputClass} sm:w-64`} />
        <Button type="submit" disabled={pending}>
          <IconSpark className={pending ? "animate-spin" : ""} /> {pending ? "Auditing…" : "Run audit"}
        </Button>
      </div>
      {pending ? (
        <p className="text-xs text-fg-3">
          Checking pages and speed. This takes about a minute
          {job.state === "waiting" ? "; you can leave this page and we'll notify you." : "."}
        </p>
      ) : null}
      {error ? <p role="alert" className="text-xs text-red">{error}</p> : null}
    </form>
  );
}
