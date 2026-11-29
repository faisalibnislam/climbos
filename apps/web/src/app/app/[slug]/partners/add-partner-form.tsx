"use client";

import { useActionState } from "react";
import { addPartner } from "@/app/partner-actions";
import type { FormState } from "@/app/actions";
import { Button, Card, inputClass } from "@/components/ui";
import { IconPlus } from "@/components/icons";

export function AddPartnerForm({ slug }: { slug: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(addPartner, undefined);
  return (
    <Card className="p-4">
      <form action={action} className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="slug" value={slug} />
        <input name="name" required placeholder="Name" className={`${inputClass} max-w-48`} />
        <select name="kind" className={`${inputClass} max-w-32`} defaultValue="creator">
          <option value="creator">Creator</option>
          <option value="affiliate">Affiliate</option>
          <option value="referrer">Referrer</option>
        </select>
        <select name="network" className={`${inputClass} max-w-32`} defaultValue="instagram">
          {["instagram", "tiktok", "youtube", "x", "linkedin", "blog"].map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
        <input name="handle" placeholder="@handle" className={`${inputClass} max-w-36`} />
        <input name="rate" inputMode="decimal" placeholder="Commission %" className={`${inputClass} max-w-32`} />
        <Button type="submit" variant="secondary" disabled={pending}><IconPlus /> Add partner</Button>
        {state?.error ? <span className="text-xs text-red">{state.error}</span> : null}
      </form>
    </Card>
  );
}
