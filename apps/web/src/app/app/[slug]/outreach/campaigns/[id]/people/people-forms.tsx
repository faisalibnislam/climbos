"use client";

import { useActionState, useTransition } from "react";
import type { FormState } from "@/app/actions";
import { addPeople, removePerson, writeFirstLines } from "@/app/outreach-campaign-actions";
import { Button, Checkbox, ErrorText, Select, toast } from "@/components/ui";
import { JobProgressPanel } from "@/components/progress";
import { useJobForm, type JobFormState } from "@/lib/use-job-form";

/** Add people from a lead list (or the companies / people picked on another page). `defaultList`: the list already picked (Lists › Email this list, ?list=). */
export function AddPeopleForm({ slug, batchId, lists, preset, defaultList }: { slug: string; batchId: string; lists: { id: string; name: string }[]; preset: { companies: string[]; people: string[] }; defaultList?: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(addPeople, undefined);
  const picked = preset.companies.length || preset.people.length;
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="batch_id" value={batchId} />
      {picked ? (
        <>
          <input type="hidden" name="company_ids" value={preset.companies.join(",")} />
          <input type="hidden" name="contact_ids" value={preset.people.join(",")} />
          <p className="text-ui">
            {preset.companies.length
              ? `${preset.companies.length} ${preset.companies.length === 1 ? "company" : "companies"} you picked`
              : `${preset.people.length} ${preset.people.length === 1 ? "person" : "people"} you picked`}
          </p>
        </>
      ) : lists.length ? (
        <Select name="list_id" aria-label="Lead list" placeholder="Pick a lead list" defaultValue={defaultList} options={lists.map((l) => ({ value: l.id, label: l.name }))} className="w-full max-w-sm" />
      ) : (
        <p className="text-ui text-fg-2">Make a lead list first in Leads, then add it here.</p>
      )}
      <Checkbox name="verified_only" defaultChecked label="Only people whose address was checked" description="Unchecked addresses are checked just before their first email. Addresses that fail are never emailed." />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="secondary" disabled={pending || (!picked && !lists.length)}>
          {pending ? "Adding…" : "Add people"}
        </Button>
        {state?.ok ? <p role="status" className="text-xs text-sage">{state.ok}</p> : null}
      </div>
      <ErrorText>{state?.error}</ErrorText>
    </form>
  );
}

/** climbOS writes a personal first line ({{first_line}}) for everyone without one. One credit each. */
export function FirstLinesButton({ slug, batchId, missing }: { slug: string; batchId: string; missing: number }) {
  const [state, action, pending] = useActionState<JobFormState, FormData>(writeFirstLines, undefined);
  const { waiting, ok, error, job } = useJobForm(state);
  return (
    <div className="flex flex-col items-end gap-2">
      <form action={action}>
        <input type="hidden" name="slug" value={slug} />
        <input type="hidden" name="batch_id" value={batchId} />
        <Button type="submit" variant="secondary" disabled={pending || waiting}>
          {pending || waiting ? "Writing…" : `Write first lines with AI (${missing})`}
        </Button>
      </form>
      {waiting ? <JobProgressPanel job={job} title="Writing first lines" compact /> : null}
      {error ? <p role="alert" className="text-xs text-red">{error}</p> : ok && !waiting ? <p role="status" className="text-xs text-sage">{ok}</p> : null}
    </div>
  );
}

export function RemovePersonButton({ slug, itemId }: { slug: string; itemId: string }) {
  const [busy, start] = useTransition();
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={busy}
      onClick={() =>
        start(async () => {
          const r = await removePerson(slug, itemId);
          if (!r.ok) toast(r.error, { tone: "error" });
        })
      }
    >
      Remove
    </Button>
  );
}
