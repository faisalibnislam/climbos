"use client";

import { useActionState } from "react";
import { deleteMyAccount, deleteWorkspace } from "@/app/account-actions";
import type { FormState } from "@/app/actions";
import { Button, Card, ErrorText, Field, inputClass } from "@/components/ui";

/** Settings › Danger zone: export and workspace deletion (owners). */
export function WorkspaceDangerZone({ slug, name }: { slug: string; name: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(deleteWorkspace, undefined);
  return (
    <Card className="flex max-w-2xl flex-col gap-5 p-5">
      <div className="flex flex-col gap-1">
        <p className="text-[13px] font-medium">Your data</p>
        <p className="text-xs text-fg-3">Download everything in this workspace as CSV files in a ZIP.</p>
        <a href={`/app/${slug}/team/export`} className="w-fit text-[13px] font-medium text-sage underline">
          Export workspace data
        </a>
      </div>
      <form action={action} noValidate className="flex flex-col gap-3 border-t border-line pt-5">
        <input type="hidden" name="slug" value={slug} />
        <div>
          <p className="text-[13px] font-medium">Delete this workspace</p>
          <p className="text-xs text-fg-3">Removes its leads, people, pages, messages and settings for good. Export first if you need them.</p>
        </div>
        <Field label={`Type "${name}" to confirm`}>
          <input name="confirm" autoComplete="off" className={inputClass} />
        </Field>
        {state?.error ? <ErrorText>{state.error}</ErrorText> : null}
        <Button type="submit" variant="danger" disabled={pending} className="w-fit">
          {pending ? "Deleting…" : "Delete workspace"}
        </Button>
      </form>
    </Card>
  );
}

/** Settings › Sign-in & security: deletes the signed-in person's account (same checks as before). */
export function DeleteAccount() {
  const [state, action, pending] = useActionState<FormState, FormData>(deleteMyAccount, undefined);
  return (
    <form action={action} noValidate className="flex flex-col gap-3">
      <div>
        <p className="text-[13px] font-medium">Delete my account</p>
        <p className="text-xs text-fg-3">
          If you&apos;re the only owner of a workspace, delete it or make someone else owner first. What you added stays in your workspaces
          without your name.
        </p>
      </div>
      <Field label='Type "delete my account" to confirm'>
        <input name="confirm" autoComplete="off" className={inputClass} />
      </Field>
      {state?.error ? <ErrorText>{state.error}</ErrorText> : null}
      <Button type="submit" variant="danger" disabled={pending} className="w-fit">
        {pending ? "Deleting…" : "Delete my account"}
      </Button>
    </form>
  );
}
