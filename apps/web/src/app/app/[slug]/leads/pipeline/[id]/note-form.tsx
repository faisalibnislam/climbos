"use client";

import { addDealNote } from "@/app/deal-actions";
import type { FormState } from "@/app/actions";
import { useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { ErrorText, textareaClass } from "@/components/ui";

export function DealNoteForm({ slug, id }: { slug: string; id: string }) {
  const { state, form } = useActionForm<FormState>(addDealNote);
  return (
    <form {...form} className="flex flex-col gap-2 border-b border-line px-4 py-3">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="id" value={id} />
      <label htmlFor={`note-${id}`} className="sr-only">Add a note</label>
      <textarea id={`note-${id}`} name="note" required maxLength={2000} placeholder="Add a note, e.g. Called, sending a quote on Friday" className={textareaClass} />
      <div className="flex items-center gap-2">
        <SubmitButton size="sm" variant="secondary">Add note</SubmitButton>
        {state?.error ? <ErrorText>{state.error}</ErrorText> : null}
      </div>
    </form>
  );
}
