"use client";

import { useActionState } from "react";
import { addPartner } from "@/app/partner-actions";
import type { FormState } from "@/app/actions";
import { Button, Card, inputClass } from "@/components/ui";
import { IconPlus } from "@/components/icons";
import { KIND_LABEL, NETWORK_LABEL } from "./labels";

const labelText = "text-xs font-medium text-fg-2";

export function AddPartnerForm({ slug }: { slug: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(addPartner, undefined);
  return (
    <Card className="p-4">
      <form action={action} className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="slug" value={slug} />
        <label className="flex w-full flex-col gap-1 sm:w-48">
          <span className={labelText}>Name</span>
          <input name="name" required placeholder="Jess Smith" className={inputClass} />
        </label>
        <label className="flex w-[calc(50%-4px)] flex-col gap-1 sm:w-32">
          <span className={labelText}>Type</span>
          <select name="kind" className={inputClass} defaultValue="creator">
            {Object.entries(KIND_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        <label className="flex w-[calc(50%-4px)] flex-col gap-1 sm:w-32">
          <span className={labelText}>Where they post</span>
          <select name="network" className={inputClass} defaultValue="instagram">
            {Object.entries(NETWORK_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        <label className="flex w-[calc(50%-4px)] flex-col gap-1 sm:w-36">
          <span className={labelText}>Handle</span>
          <input name="handle" placeholder="@handle (optional)" className={inputClass} />
        </label>
        <label className="flex w-[calc(50%-4px)] flex-col gap-1 sm:w-32">
          <span className={labelText}>Commission %</span>
          <input name="rate" inputMode="decimal" placeholder="Optional" className={inputClass} />
        </label>
        <Button type="submit" variant="secondary" disabled={pending} className="h-9"><IconPlus /> {pending ? "Adding…" : "Add partner"}</Button>
        {state?.error ? <span role="alert" className="w-full text-xs text-red">{state.error}</span> : null}
      </form>
    </Card>
  );
}
