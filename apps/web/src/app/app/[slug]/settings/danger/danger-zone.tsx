"use client";

import { deleteMyAccount, deleteWorkspace } from "@/app/account-actions";
import type { FormState } from "@/app/actions";
import { useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Card, ErrorText, Field, inputClass } from "@/components/ui";

/** Settings › Danger zone: export and workspace deletion (owners). */
export function WorkspaceDangerZone({ slug, name }: { slug: string; name: string }) {
  const { state, form } = useActionForm<FormState>(deleteWorkspace);
  return (
    <Card className="flex max-w-2xl flex-col gap-5 p-5">
      <div className="flex flex-col gap-1">
        <h3 className="text-section-title">Your data</h3>
        <p className="text-meta text-fg-2">Download everything in this workspace as CSV files in a ZIP.</p>
        <a href={`/app/${slug}/team/export`} className="w-fit text-ui font-medium text-sage underline">
          Export workspace data
        </a>
      </div>
      <form {...form} noValidate className="flex flex-col gap-3 border-t border-line pt-5">
        <input type="hidden" name="slug" value={slug} />
        <div>
          <h3 className="text-section-title">Delete this workspace</h3>
          <p className="text-meta text-fg-2">Removes its leads, people, pages, messages and settings for good. Export first if you need them.</p>
        </div>
        <Field label={`Type "${name}" to confirm`}>
          <input name="confirm" autoComplete="off" className={inputClass} />
        </Field>
        {state?.error ? <ErrorText>{state.error}</ErrorText> : null}
        <SubmitButton variant="danger" className="w-fit">
          Delete workspace
        </SubmitButton>
      </form>
    </Card>
  );
}

/** Settings › Sign-in & security: deletes the signed-in person's account (same checks as before). */
export function DeleteAccount() {
  const { state, form } = useActionForm<FormState>(deleteMyAccount);
  return (
    <form {...form} noValidate className="flex flex-col gap-3">
      <div>
        <h3 className="text-section-title">Delete my account</h3>
        <p className="text-meta text-fg-2">
          If you&apos;re the only owner of a workspace, delete it or make someone else owner first. What you added stays in your workspaces
          without your name.
        </p>
      </div>
      <Field label='Type "delete my account" to confirm'>
        <input name="confirm" autoComplete="off" className={inputClass} />
      </Field>
      {state?.error ? <ErrorText>{state.error}</ErrorText> : null}
      <SubmitButton variant="danger" className="w-fit">
          Delete my account
        </SubmitButton>
    </form>
  );
}
