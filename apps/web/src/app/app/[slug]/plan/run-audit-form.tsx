"use client";

import { useActionState } from "react";
import { runAudit } from "@/app/audit-actions";
import type { FormState } from "@/app/actions";
import { Button, inputClass } from "@/components/ui";
import { IconSpark } from "@/components/icons";

export function RunAuditForm({ slug, defaultUrl }: { slug: string; defaultUrl: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(runAudit, undefined);
  return (
    <form action={action} className="flex w-full max-w-md flex-col gap-1.5 sm:w-auto">
      <input type="hidden" name="slug" value={slug} />
      <div className="flex gap-2">
        <input name="url" defaultValue={defaultUrl.replace(/^https?:\/\//, "")} placeholder="yourwebsite.com" required className={`${inputClass} sm:w-64`} />
        <Button type="submit" disabled={pending}>
          <IconSpark className={pending ? "animate-spin" : ""} /> {pending ? "Auditing…" : "Run audit"}
        </Button>
      </div>
      {pending ? <p className="text-xs text-fg-3">Checking pages and speed. This takes about a minute.</p> : null}
      {state?.error ? <p role="alert" className="text-xs text-red">{state.error}</p> : null}
    </form>
  );
}
