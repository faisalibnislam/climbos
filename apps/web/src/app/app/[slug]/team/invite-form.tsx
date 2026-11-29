"use client";

import { useActionState, useState } from "react";
import { inviteMember, type FormState } from "@/app/actions";
import { Button, Card, ErrorText, Field, inputClass } from "@/components/ui";

export function InviteForm({ slug }: { slug: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(inviteMember, undefined);
  const [copied, setCopied] = useState(false);

  async function copy(link: string) {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  return (
    <Card className="flex h-fit flex-col gap-4 p-4">
      <div>
        <p className="text-[13px] font-medium">Invite someone</p>
        <p className="text-xs text-fg-3">They sign in with Google using this email address.</p>
      </div>
      <form action={action} className="flex flex-col gap-3">
        <input type="hidden" name="slug" value={slug} />
        <Field label="Email">
          <input name="email" type="email" required placeholder="sam@acmedental.co.uk" className={inputClass} />
        </Field>
        <Field label="Role">
          <select name="role" className={inputClass} defaultValue="editor">
            <option value="editor">Editor: can approve work</option>
            <option value="viewer">Viewer: can look</option>
          </select>
        </Field>
        <ErrorText>{state?.error}</ErrorText>
        <Button type="submit" disabled={pending}>{pending ? "Creating invite…" : "Create invite"}</Button>
      </form>
      {state?.link ? (
        <div className="flex flex-col gap-2 rounded-md bg-lime-soft p-3">
          <p className="text-xs text-sage">{state.ok}</p>
          <div className="flex gap-2">
            <input readOnly value={state.link} className={`${inputClass} font-mono text-xs`} onFocus={(e) => e.currentTarget.select()} />
            <Button type="button" variant="secondary" onClick={() => copy(state.link!)}>{copied ? "Copied" : "Copy"}</Button>
          </div>
        </div>
      ) : null}
    </Card>
  );
}
