"use client";

import { useActionState, useMemo, useState } from "react";
import { erasePerson } from "@/app/crm-actions";
import type { FormState } from "@/app/actions";
import { Button, Checkbox, ErrorText, Field, Select, useConfirmSubmit } from "@/components/ui";

type Person = { id: string; name: string };

/**
 * Danger zone control for a right-to-erasure request. With one person it erases
 * them; with `pick` (a company's people) it asks which one. Shown only to
 * owners and editors, the roles the database allows to erase.
 */
export function ErasePersonForm({ slug, people, pick = false }: { slug: string; people: Person[]; pick?: boolean }) {
  const [state, action, pending] = useActionState<FormState, FormData>(erasePerson, undefined);
  const [chosen, setChosen] = useState(!pick && people.length === 1 ? people[0]!.id : "");
  const name = people.find((p) => p.id === chosen)?.name ?? "this person";
  const onSubmit = useConfirmSubmit(
    useMemo(
      () => ({
        title: `Erase ${name}?`,
        body: "Their details, form answers, email history and outreach records will be removed. This can't be undone.",
        confirmLabel: "Erase person",
        destructive: true,
      }),
      [name],
    ),
  );
  if (!people.length) return null;
  return (
    <form action={action} onSubmit={onSubmit} className="flex flex-col gap-3">
      <input type="hidden" name="slug" value={slug} />
      <p className="text-xs text-fg-2">
        For when someone asks you to delete their data. Removes their details, form answers, email history and outreach records. This
        can&apos;t be undone.
      </p>
      {!pick && people.length === 1 ? (
        <input type="hidden" name="id" value={chosen} />
      ) : (
        <Field label="Person">
          <Select
            name="id"
            required
            value={chosen}
            onValueChange={setChosen}
            placeholder="Choose someone"
            options={people.map((p) => ({ value: p.id, label: p.name }))}
          />
        </Field>
      )}
      <Checkbox
        name="suppress"
        defaultChecked
        label="Never contact this person again"
        description={<>Adds them to your do-not-contact list, so imports and outreach skip them. Their email itself isn&apos;t kept.</>}
      />
      {state?.error ? <ErrorText>{state.error}</ErrorText> : null}
      <div>
        <Button type="submit" size="sm" variant="danger" disabled={pending || !chosen}>{pending ? "Erasing…" : "Erase this person"}</Button>
      </div>
    </form>
  );
}
