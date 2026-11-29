"use client";

import { useActionState, useEffect, useRef } from "react";
import { addDealNote } from "@/app/deal-actions";
import type { FormState } from "@/app/actions";
import { Button, ErrorText, textareaClass } from "@/components/ui";

export function DealNoteForm({ slug, id }: { slug: string; id: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(addDealNote, undefined);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok) form.current?.reset();
  }, [state]);
  return (
    <form ref={form} action={action} className="flex flex-col gap-2 border-b border-line px-4 py-3">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="id" value={id} />
      <label htmlFor={`note-${id}`} className="sr-only">Add a note</label>
      <textarea id={`note-${id}`} name="note" required maxLength={2000} placeholder="Add a note, e.g. Called, sending a quote on Friday" className={textareaClass} />
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" variant="secondary" disabled={pending}>{pending ? "Saving…" : "Add note"}</Button>
        {state?.error ? <ErrorText>{state.error}</ErrorText> : null}
      </div>
    </form>
  );
}
