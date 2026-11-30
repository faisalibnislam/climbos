"use client";

import { useState } from "react";
import { editOutreachEmail, removeOutreachPerson } from "@/app/outreach-actions";
import type { FormState } from "@/app/actions";
import { useActionForm, FormMessage } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { inputClass, textareaClass } from "@/components/ui";

export type OutreachPerson = { id: string; name: string; email: string; company: string | null; subject: string; body: string; own: boolean; sendAfter: string | null };

/** Every email in a waiting outreach batch: read, edit or remove each one before approving. */
export function OutreachPeople({ slug, people, canEdit }: { slug: string; people: OutreachPerson[]; canEdit: boolean }) {
  const [open, setOpen] = useState(people.length <= 3);
  if (!people.length) return null;
  return (
    <div className="mt-2 flex flex-col gap-2">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="w-fit text-xs font-medium text-sage hover:text-fg">
        {open ? "Hide the emails" : `Read all ${people.length} emails`}
      </button>
      {open ? (
        <ul className="flex flex-col gap-2">
          {people.map((p) => (
            <Person key={p.id} slug={slug} p={p} canEdit={canEdit} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function Person({ slug, p, canEdit }: { slug: string; p: OutreachPerson; canEdit: boolean }) {
  const [editing, setEditing] = useState(false);
  // The editor closes once the email is saved; after an error it stays open with what was typed.
  const { state: saved, form: saveForm } = useActionForm<FormState>(editOutreachEmail, {
    onResult: (s) => {
      if (!s?.error) setEditing(false);
    },
  });
  const { state: removed, pending: removing, form: removeForm } = useActionForm<FormState>(removeOutreachPerson);
  const error = saved?.error ?? removed?.error;
  return (
    <li className="flex flex-col gap-1.5 rounded-[8px] border border-line bg-surface p-2.5 text-xs">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="min-w-0 text-fg">
          <span className="font-medium">{p.name}</span>
          <span className="text-fg-2"> · {p.email}{p.company ? ` · ${p.company}` : ""}</span>
        </p>
        {p.sendAfter ? <span className="text-fg-2">Goes on {new Date(p.sendAfter).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })}</span> : null}
      </div>
      {editing ? (
        <form
          {...saveForm}
          noValidate
          className="flex flex-col gap-1.5"
        >
          <input type="hidden" name="slug" value={slug} />
          <input type="hidden" name="item_id" value={p.id} />
          <input name="subject" defaultValue={p.subject} maxLength={200} aria-label="Subject" className={inputClass} />
          <textarea name="body" defaultValue={p.body} maxLength={5000} rows={7} aria-label="Email" className={textareaClass} />
          <div className="flex gap-2">
            <SubmitButton size="sm">Save email</SubmitButton>
            <button type="button" onClick={() => setEditing(false)} className="inline-flex h-7 items-center rounded-[8px] border border-line-2 px-2.5 hover:bg-surface-2">
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <>
          <p className="font-medium text-fg">{p.subject}</p>
          <p className="whitespace-pre-wrap text-fg-2">{p.body}</p>
          {!p.own ? <p className="text-fg-2">From the batch template.</p> : null}
          {canEdit ? (
            <div className="flex gap-3 pt-0.5">
              <button type="button" onClick={() => setEditing(true)} className="font-medium text-sage hover:text-fg">
                Edit
              </button>
              <form {...removeForm}>
                <input type="hidden" name="slug" value={slug} />
                <input type="hidden" name="item_id" value={p.id} />
                <button type="submit" disabled={removing} className="text-fg-3 hover:text-red">
                  {removing ? "Removing…" : "Remove"}
                </button>
              </form>
            </div>
          ) : null}
        </>
      )}
      <FormMessage state={{ error }} />
      {saved?.ok && !editing ? <p className="text-sage">Saved. The request was renewed with your change.</p> : null}
    </li>
  );
}
