"use client";

import { useActionState } from "react";
import { deleteMyAccount, deleteWorkspace } from "@/app/account-actions";
import type { FormState } from "@/app/actions";
import { Button, Card, ErrorText, Field, inputClass } from "@/components/ui";

/** Export, workspace deletion (owners) and account deletion (everyone), on the Team page. */
export function DangerZone({ slug, name, owner }: { slug: string; name: string; owner: boolean }) {
  const [wsState, wsAction, wsPending] = useActionState<FormState, FormData>(deleteWorkspace, undefined);
  const [meState, meAction, mePending] = useActionState<FormState, FormData>(deleteMyAccount, undefined);
  return (
    <Card className="flex h-fit flex-col gap-5 p-4">
      {owner ? (
        <>
          <div className="flex flex-col gap-1">
            <p className="text-[13px] font-medium">Your data</p>
            <p className="text-xs text-fg-3">Download everything in this workspace as CSV files in a ZIP.</p>
            <a href={`/app/${slug}/team/export`} className="text-[13px] font-medium text-sage underline">
              Export workspace data
            </a>
          </div>
          <form action={wsAction} className="flex flex-col gap-3">
            <input type="hidden" name="slug" value={slug} />
            <div>
              <p className="text-[13px] font-medium">Delete this workspace</p>
              <p className="text-xs text-fg-3">Removes its leads, people, pages, messages and settings for good. Export first if you need them.</p>
            </div>
            <Field label={`Type "${name}" to confirm`}>
              <input name="confirm" required autoComplete="off" className={inputClass} />
            </Field>
            {wsState?.error ? <ErrorText>{wsState.error}</ErrorText> : null}
            <Button type="submit" variant="danger" disabled={wsPending}>
              {wsPending ? "Deleting…" : "Delete workspace"}
            </Button>
          </form>
        </>
      ) : null}
      <form action={meAction} className="flex flex-col gap-3">
        <div>
          <p className="text-[13px] font-medium">Delete your account</p>
          <p className="text-xs text-fg-3">
            If you&apos;re the only owner of a workspace, delete it or make someone else owner first. What you added stays in your
            workspaces without your name.
          </p>
        </div>
        <Field label='Type "delete my account" to confirm'>
          <input name="confirm" required autoComplete="off" className={inputClass} />
        </Field>
        {meState?.error ? <ErrorText>{meState.error}</ErrorText> : null}
        <Button type="submit" variant="danger" disabled={mePending}>
          {mePending ? "Deleting…" : "Delete my account"}
        </Button>
      </form>
    </Card>
  );
}
