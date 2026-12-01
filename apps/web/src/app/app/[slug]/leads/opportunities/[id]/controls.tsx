"use client";

// The opportunity's own controls: status and assignee (saved as soon as they
// change), notes (autosave), "Create outreach task" (a task only: nothing is
// sent) and the task list. Each says when it saved, or why it didn't.

import { useId, useState } from "react";
import { assignOpportunity, createOpportunityTask, saveOpportunityNotes, setOpportunityStatus, setOpportunityTaskDone } from "@/app/intel-actions";
import { FormMessage, useActionForm } from "@/components/action-form";
import { AutoFieldFrame, AutoText, useAutosave } from "@/components/autosave";
import { SubmitButton } from "@/components/submit-button";
import { Checkbox, Field, Select, inputClass } from "@/components/ui";
import type { FormState } from "@/app/actions";
import { OPPORTUNITY_STATUS_LABEL } from "@/lib/intel";

const STATUS_OPTIONS = (Object.keys(OPPORTUNITY_STATUS_LABEL) as (keyof typeof OPPORTUNITY_STATUS_LABEL)[]).map((s) => ({ value: s, label: OPPORTUNITY_STATUS_LABEL[s] }));

export function StatusControl({ slug, id, initial, disabled = false }: { slug: string; id: string; initial: string; disabled?: boolean }) {
  const htmlId = useId();
  const [value, setValue] = useState(initial);
  const auto = useAutosave({ initial, save: (v: string) => setOpportunityStatus(slug, id, v) });
  return (
    <AutoFieldFrame label="Status" htmlFor={htmlId} state={auto.state} onRetry={() => void auto.retry()}>
      <Select
        id={htmlId}
        value={value}
        disabled={disabled}
        options={STATUS_OPTIONS}
        onValueChange={(v) => {
          setValue(v);
          void auto.commit(v);
        }}
      />
    </AutoFieldFrame>
  );
}

export function AssigneeControl({ slug, id, initial, members, disabled = false }: { slug: string; id: string; initial: string; members: { id: string; name: string }[]; disabled?: boolean }) {
  const htmlId = useId();
  const [value, setValue] = useState(initial);
  const auto = useAutosave({ initial, save: (v: string) => assignOpportunity(slug, id, v) });
  return (
    <AutoFieldFrame label="Assigned to" htmlFor={htmlId} state={auto.state} onRetry={() => void auto.retry()}>
      <Select
        id={htmlId}
        value={value}
        disabled={disabled}
        options={[{ value: "", label: "No one yet" }, ...members.map((m) => ({ value: m.id, label: m.name }))]}
        onValueChange={(v) => {
          setValue(v);
          void auto.commit(v);
        }}
      />
    </AutoFieldFrame>
  );
}

export function NotesField({ slug, id, initial, disabled = false }: { slug: string; id: string; initial: string; disabled?: boolean }) {
  return (
    <AutoText
      label="Notes"
      hint="For the team. Saved as you type."
      initial={initial}
      save={(v) => saveOpportunityNotes(slug, id, v)}
      multiline
      rows={4}
      maxLength={4000}
      disabled={disabled}
    />
  );
}

/** "Create outreach task": adds a task for the team. It never sends anything. */
export function OutreachTaskForm({
  slug,
  id,
  suggestedTitle,
  contacts,
  defaultContact,
  members,
  defaultAssignee,
}: {
  slug: string;
  id: string;
  suggestedTitle: string;
  contacts: { id: string; name: string }[];
  defaultContact: string;
  members: { id: string; name: string }[];
  defaultAssignee: string;
}) {
  const { state, form } = useActionForm<FormState>(createOpportunityTask, { resetOnSuccess: true });
  return (
    <form {...form} className="flex flex-col gap-3">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="id" value={id} />
      <Field label="Task">
        <input name="title" defaultValue={suggestedTitle} maxLength={200} required className={inputClass} />
      </Field>
      <Field label="Who to contact">
        <Select name="contact" defaultValue={defaultContact} options={[{ value: "", label: contacts.length ? "Nobody in particular" : "No people at this company yet" }, ...contacts.map((c) => ({ value: c.id, label: c.name }))]} />
      </Field>
      <Field label="For">
        <Select name="assignee" defaultValue={defaultAssignee} options={[{ value: "", label: "Me" }, ...members.map((m) => ({ value: m.id, label: m.name }))]} />
      </Field>
      <p className="text-meta text-fg-2">This adds a task for the team. Nothing is sent to anyone.</p>
      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton size="sm" variant="secondary" pendingLabel="Creating…">
          Create outreach task
        </SubmitButton>
        <FormMessage state={state} />
      </div>
    </form>
  );
}

export function TaskDone({ slug, taskId, done, label }: { slug: string; taskId: string; done: boolean; label: string }) {
  const [checked, setChecked] = useState(done);
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <Checkbox
        checked={checked}
        label={label}
        onCheckedChange={async (v: boolean) => {
          setChecked(v);
          setError(null);
          const r = await setOpportunityTaskDone(slug, taskId, v);
          if (!r.ok) {
            setChecked(!v);
            setError("error" in r ? r.error : "Couldn't save");
          }
        }}
      />
      {error ? (
        <span role="alert" className="text-meta text-red">
          {error}
        </span>
      ) : null}
    </span>
  );
}
