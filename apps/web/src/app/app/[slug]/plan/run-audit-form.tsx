"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { runAudit, type AuditState } from "@/app/audit-actions";
import { FormMessage, useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { inputClass } from "@/components/ui";
import { IconSpark } from "@/components/icons";
import { useJobRequest } from "@/lib/use-job-request";

/**
 * Checks the website. With a known address (the business profile's, or the
 * last audit's) it is one button: "Check again" in the page header, or
 * "Check my website" on first run. Without one, it asks for the address.
 * Changing the website itself lives in Settings.
 */
export function RunAuditForm({
  slug,
  url,
  label = "Check my website",
  variant = "primary",
  align = "start",
}: {
  slug: string;
  /** The address to check. Empty: show an address field. */
  url: string;
  label?: string;
  variant?: "primary" | "secondary";
  align?: "start" | "center";
}) {
  const router = useRouter();
  const { state, pending: submitting, form } = useActionForm<AuditState>(runAudit);
  // With the worker on, the action returns a job request; follow it, then show the results.
  const job = useJobRequest(state?.requestId);
  const finished = job.state === "done" || job.state === "failed";
  useEffect(() => {
    if (finished) router.refresh();
  }, [finished, router]);
  const pending = submitting || job.state === "waiting";
  const error = state?.error ?? (job.state === "failed" ? "The check didn't finish. The site may be blocking us or answering slowly. Try again." : null);

  return (
    <form {...form} className={`flex max-w-md flex-col gap-1.5 ${align === "center" ? "items-center text-center" : "items-start"}`}>
      <input type="hidden" name="slug" value={slug} />
      <div className="flex w-full flex-wrap justify-center gap-2">
        {url ? (
          <input type="hidden" name="url" value={url} />
        ) : (
          <input name="url" aria-label="Your website" placeholder="yourwebsite.com" required className={`${inputClass} min-w-0 flex-1 sm:w-64`} />
        )}
        <SubmitButton pending={pending} variant={variant} icon={<IconSpark />} pendingLabel="Checking…">
          {label}
        </SubmitButton>
      </div>
      {pending ? <p className="text-meta text-fg-2">This takes about a minute{job.state === "waiting" ? ". You can leave this page; we'll let you know." : "."}</p> : null}
      <FormMessage state={error ? { error } : null} />
    </form>
  );
}
