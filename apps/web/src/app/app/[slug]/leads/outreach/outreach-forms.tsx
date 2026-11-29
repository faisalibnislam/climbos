"use client";

import Link from "next/link";
import { useActionState } from "react";
import { OUTREACH_VARIABLES } from "@climbos/leads/outreach";
import type { FormState } from "@/app/actions";
import { createBatch, requestBatchApproval, saveBatch, saveOutreachSettings } from "@/app/outreach-actions";
import { Button, Field, inputClass, textareaClass } from "@/components/ui";

function Status({ state }: { state: FormState }) {
  if (state?.error)
    return (
      <span className="text-xs text-red">
        {state.error}{" "}
        {state.link ? (
          <Link href={state.link} className="underline">
            Open
          </Link>
        ) : null}
      </span>
    );
  if (state?.ok)
    return (
      <span className="text-xs text-sage">
        {state.ok}{" "}
        {state.link ? (
          <Link href={state.link} className="underline">
            Open
          </Link>
        ) : null}
      </span>
    );
  return null;
}

export type OutreachSettingsValues = { dailyLimit: number; dailyMax: number; paused: boolean; managed: boolean };

export function OutreachSettingsForm({ slug, values, isOwner }: { slug: string; values: OutreachSettingsValues; isOwner: boolean }) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveOutreachSettings, undefined);
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="slug" value={slug} />
      <fieldset disabled={!isOwner} className="flex flex-col gap-3">
        <Field label="New people a day" hint={`Up to ${values.dailyMax}. Low numbers keep replies personal and inboxes healthy.`}>
          <input name="daily_limit" type="number" min={1} max={values.dailyMax} defaultValue={values.dailyLimit} className={`${inputClass} max-w-28`} />
        </Field>
        <label className="flex items-start gap-2 text-[13px]">
          <input type="checkbox" name="paused" defaultChecked={values.paused} className="mt-1" />
          <span>
            Pause outreach
            <span className="block text-xs text-fg-3">
              {values.managed
                ? "No one new is emailed. People already started still get their follow-ups unless you cancel the batch."
                : "Nothing is sent from your mailbox until you switch this off."}
            </span>
          </span>
        </label>
      </fieldset>
      {isOwner ? (
        <div className="flex items-center gap-3">
          <Button type="submit" size="sm" disabled={pending}>
            {pending ? "Saving…" : "Save settings"}
          </Button>
          <Status state={state} />
        </div>
      ) : (
        <p className="text-xs text-fg-3">Only the workspace owner can change these.</p>
      )}
    </form>
  );
}

export function NewBatchForm({ slug, lists }: { slug: string; lists: { id: string; name: string; kind: string }[] }) {
  const [state, action, pending] = useActionState<FormState, FormData>(createBatch, undefined);
  if (!lists.length)
    return (
      <p className="text-[13px] text-fg-2">
        Make a lead list first: on{" "}
        <Link href={`/app/${slug}/leads/companies`} className="underline hover:text-fg">
          Companies
        </Link>
        , tick the companies you want and press Add to list.
      </p>
    );
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="slug" value={slug} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Lead list">
          <select name="list_id" required className={inputClass} defaultValue="">
            <option value="" disabled>
              Pick a list
            </option>
            {lists.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
                {l.kind === "filter" ? " (saved filter)" : ""}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Batch name" hint="Optional; defaults to the list's name.">
          <input name="name" maxLength={120} className={inputClass} />
        </Field>
      </div>
      <label className="flex items-center gap-2 text-[13px]">
        <input type="checkbox" name="include_unverified" /> Include people whose email isn&apos;t verified yet (more bounces, which hurt deliverability)
      </label>
      <p className="text-xs text-fg-3">
        Takes up to 500 business contacts with an email from the companies on the list. Leaves out consumers, anyone unsubscribed or on your do-not-contact list, and anyone in another batch in the last 90 days.
      </p>
      <div className="flex items-center gap-3">
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? "Building…" : "Build batch"}
        </Button>
        <Status state={state} />
      </div>
    </form>
  );
}

export type StepValues = { name: string; subject: string; body0: string; body1: string; delay1: number; body2: string; delay2: number };

export function StepsForm({ slug, batchId, values }: { slug: string; batchId: string; values: StepValues }) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveBatch, undefined);
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="batch_id" value={batchId} />
      <Field label="Batch name">
        <input name="name" required maxLength={120} defaultValue={values.name} className={inputClass} />
      </Field>
      <fieldset className="flex flex-col gap-3 rounded-lg border border-line p-4">
        <legend className="px-1 text-[13px] font-medium">First email</legend>
        <Field label="Subject">
          <input name="subject_0" required maxLength={200} defaultValue={values.subject} className={inputClass} />
        </Field>
        <Field label="Message" hint="Plain text. Your sender name and postal address (from Business profile) are added at the end, then an unsubscribe link.">
          <textarea name="body_0" required maxLength={5000} rows={8} defaultValue={values.body0} className={textareaClass} />
        </Field>
      </fieldset>
      {[1, 2].map((n) => (
        <fieldset key={n} className="flex flex-col gap-3 rounded-lg border border-line p-4">
          <legend className="px-1 text-[13px] font-medium">Follow-up {n} (optional)</legend>
          <Field label="Wait (working days)" hint="After the previous email. Sent in the same thread, and only if they haven't replied.">
            <input name={`delay_${n}`} type="number" min={1} max={30} defaultValue={n === 1 ? values.delay1 : values.delay2} className={`${inputClass} max-w-24`} />
          </Field>
          <Field label="Message" hint="Leave empty for no follow-up.">
            <textarea name={`body_${n}`} maxLength={5000} rows={4} defaultValue={n === 1 ? values.body1 : values.body2} className={textareaClass} />
          </Field>
        </fieldset>
      ))}
      <p className="text-xs text-fg-3">
        Variables: {OUTREACH_VARIABLES.map((v) => `{{${v}}}`).join(", ")}. Add a fallback for people without one: {"{{first_name|there}}"}.
      </p>
      <div className="flex items-center gap-3">
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? "Saving…" : "Save emails"}
        </Button>
        <Status state={state} />
      </div>
    </form>
  );
}

export function RequestApprovalButton({ slug, batchId, again }: { slug: string; batchId: string; again: boolean }) {
  const [state, action, pending] = useActionState<FormState, FormData>(requestBatchApproval, undefined);
  return (
    <form action={action} className="flex flex-wrap items-center gap-3">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="batch_id" value={batchId} />
      <Button type="submit" size="sm" disabled={pending}>
        {pending ? "Asking…" : again ? "Ask again" : "Ask the owner to approve"}
      </Button>
      <Status state={state} />
    </form>
  );
}
