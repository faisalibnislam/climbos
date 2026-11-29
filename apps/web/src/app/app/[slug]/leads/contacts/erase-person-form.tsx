"use client";

import { useActionState, useState } from "react";
import { erasePerson } from "@/app/crm-actions";
import type { FormState } from "@/app/actions";
import { Button, ErrorText, Field, inputClass } from "@/components/ui";

type Person = { id: string; name: string };

/**
 * Danger zone control for a right-to-erasure request. With one person it erases
 * them; with `pick` (a company's people) it asks which one. Shown only to
 * owners and editors, the roles the database allows to erase.
 */
export function ErasePersonForm({ slug, people, pick = false }: { slug: string; people: Person[]; pick?: boolean }) {
  const [state, action, pending] = useActionState<FormState, FormData>(erasePerson, undefined);
  const [chosen, setChosen] = useState(!pick && people.length === 1 ? people[0]!.id : "");
  if (!people.length) return null;
  const name = people.find((p) => p.id === chosen)?.name ?? "this person";
  return (
    <form
      action={action}
      onSubmit={(e) => {
        if (!window.confirm(`Erase ${name}? Their details, form answers, email history and outreach records will be removed. This can't be undone.`)) e.preventDefault();
      }}
      className="flex flex-col gap-3"
    >
      <input type="hidden" name="slug" value={slug} />
      <p className="text-xs text-fg-2">
        For when someone asks you to delete their data. Removes their details, form answers, email history and outreach records. This
        can&apos;t be undone.
      </p>
      {!pick && people.length === 1 ? (
        <input type="hidden" name="id" value={chosen} />
      ) : (
        <Field label="Person">
          <select name="id" required value={chosen} onChange={(e) => setChosen(e.target.value)} className={inputClass}>
            <option value="" disabled>Choose someone</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Field>
      )}
      <label className="flex items-start gap-2 text-[13px]">
        <input type="checkbox" name="suppress" defaultChecked className="mt-0.5" />
        <span>
          Never contact this person again
          <span className="block text-xs text-fg-3">Adds them to your do-not-contact list, so imports and outreach skip them. Their email itself isn&apos;t kept.</span>
        </span>
      </label>
      {state?.error ? <ErrorText>{state.error}</ErrorText> : null}
      <div>
        <Button type="submit" size="sm" variant="danger" disabled={pending || !chosen}>{pending ? "Erasing…" : "Erase this person"}</Button>
      </div>
    </form>
  );
}
