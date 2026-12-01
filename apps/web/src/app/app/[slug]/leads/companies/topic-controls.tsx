"use client";

import { useState } from "react";
import { regroupTopics, setExampleCustomer, setLookalikeOn } from "@/app/topic-actions";
import { useActionForm, FormMessage } from "@/components/action-form";
import { SaveStatus, useAutosave } from "@/components/autosave";
import { JobProgressPanel } from "@/components/progress";
import { SubmitButton } from "@/components/submit-button";
import { Switch } from "@/components/ui/choices";
import { JOB_STAGES } from "@/lib/job-stages";
import { useJobForm, type JobFormState } from "@/lib/use-job-form";

/** Regroup now: queues the grouping job and follows it with the progress panel (it can take minutes). */
export function RegroupButton({ slug, label = "Regroup now" }: { slug: string; label?: string }) {
  const { state, pending, form } = useActionForm<JobFormState>(regroupTopics);
  const { waiting, ok, error, job } = useJobForm(state);
  const busy = pending || waiting;
  return (
    <div className="flex flex-col items-end gap-2">
      <form {...form} className="flex flex-wrap items-center gap-2">
        <input type="hidden" name="slug" value={slug} />
        <SubmitButton size="sm" variant="secondary" pendingLabel="Grouping…" pending={busy}>
          {label}
        </SubmitButton>
        <FormMessage state={{ error, ok: busy ? undefined : ok }} />
      </form>
      {waiting ? (
        <div className="w-full sm:w-96">
          <JobProgressPanel job={job} title="Grouping companies by topic" stages={JOB_STAGES.topic_rebuild} compact />
        </div>
      ) : null}
    </div>
  );
}

/** "Use as an example customer" on a company page: saves as soon as it changes. */
export function ExampleCustomerSwitch({ slug, companyId, initial }: { slug: string; companyId: string; initial: boolean }) {
  const [on, setOn] = useState(initial);
  const auto = useAutosave<boolean>({ initial, save: (v) => setExampleCustomer(slug, companyId, v), delay: 0 });
  return (
    <span className="flex items-center gap-2">
      <Switch
        checked={on}
        label="Example customer"
        description="Look-alikes are scored against your example customers and won deals."
        onCheckedChange={(v) => {
          setOn(v);
          void auto.commit(v);
        }}
      />
      <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />
    </span>
  );
}

/** Leads › Scoring: the optional "Similar to your customers" bonus. */
export function LookalikeSwitch({ slug, initial, disabled }: { slug: string; initial: boolean; disabled?: boolean }) {
  const [on, setOn] = useState(initial);
  const auto = useAutosave<boolean>({ initial, save: (v) => setLookalikeOn(slug, v), delay: 0 });
  return (
    <span className="flex items-center gap-2">
      <Switch
        checked={on}
        disabled={disabled}
        label="Similar to your customers"
        description="Up to 10 bonus points for companies whose websites read like your example customers'."
        onCheckedChange={(v) => {
          setOn(v);
          void auto.commit(v);
        }}
      />
      <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />
    </span>
  );
}
