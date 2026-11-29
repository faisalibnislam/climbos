"use client";

import { useActionState } from "react";
import type { FormState } from "@/app/actions";
import { addSendingDomain, checkSendingDomain, disconnectLivoform, importLivoform, removeSendingDomain } from "@/app/polish-actions";
import { Button, inputClass } from "@/components/ui";
import { IconPlus } from "@/components/icons";

function Message({ state }: { state: FormState }) {
  if (state?.error) return <span role="alert" className="text-xs text-red">{state.error}</span>;
  if (state?.ok) return <span role="status" className="text-xs text-sage">{state.ok}</span>;
  return null;
}

export function LivoformImport({ slug }: { slug: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(importLivoform, undefined);
  const [dState, disconnect, dPending] = useActionState<FormState, FormData>(disconnectLivoform, undefined);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <form action={action}>
          <input type="hidden" name="slug" value={slug} />
          <Button type="submit" variant="secondary" size="sm" disabled={pending}>{pending ? "Importing…" : "Import new responses"}</Button>
        </form>
        <form action={disconnect}>
          <input type="hidden" name="slug" value={slug} />
          <Button type="submit" variant="ghost" size="sm" disabled={dPending}>Disconnect</Button>
        </form>
      </div>
      <Message state={state ?? dState} />
    </div>
  );
}

export function AddDomainForm({ slug }: { slug: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(addSendingDomain, undefined);
  return (
    <form action={action} className="flex flex-col gap-1.5">
      <input type="hidden" name="slug" value={slug} />
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex w-full min-w-0 items-center gap-1 sm:w-96">
          <input name="from_local" defaultValue="hello" aria-label="Address before the @" className={`${inputClass.replace("w-full", "w-24")} shrink-0`} autoComplete="off" />
          <span className="text-fg-3">@</span>
          <input name="domain" placeholder="yourbusiness.com" aria-label="Domain" required className={`${inputClass.replace("w-full", "w-0 flex-1")} min-w-0`} autoComplete="off" inputMode="url" />
        </div>
        <Button type="submit" variant="secondary" disabled={pending}><IconPlus /> Add domain</Button>
      </div>
      <Message state={state} />
    </form>
  );
}

export function DomainActions({ slug, id, canCheck }: { slug: string; id: string; canCheck: boolean }) {
  const [cState, check, cPending] = useActionState<FormState, FormData>(checkSendingDomain, undefined);
  const [rState, remove, rPending] = useActionState<FormState, FormData>(removeSendingDomain, undefined);
  return (
    <div className="flex flex-col items-start gap-1 sm:items-end">
      <div className="flex gap-1">
        {canCheck ? (
          <form action={check}>
            <input type="hidden" name="slug" value={slug} />
            <input type="hidden" name="id" value={id} />
            <Button type="submit" variant="secondary" size="sm" disabled={cPending}>{cPending ? "Checking…" : "Check now"}</Button>
          </form>
        ) : null}
        <form action={remove}>
          <input type="hidden" name="slug" value={slug} />
          <input type="hidden" name="id" value={id} />
          <Button type="submit" variant="ghost" size="sm" disabled={rPending}>Remove</Button>
        </form>
      </div>
      <Message state={cState ?? rState} />
    </div>
  );
}
