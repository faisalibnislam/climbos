"use client";

import { useActionState } from "react";
import type { FormState } from "@/app/actions";
import { disconnectLivoform, importLivoform } from "@/app/polish-actions";
import { Button } from "@/components/ui";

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
