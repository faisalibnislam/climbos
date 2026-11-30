"use client";

import { useState } from "react";
import { inviteMember, type FormState } from "@/app/actions";
import { useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Button, Card, ErrorText, Field, inputClass } from "@/components/ui";
import { Segmented } from "@/components/ui/segmented";

export function InviteForm({ slug }: { slug: string }) {
  const { state, form } = useActionForm<FormState>(inviteMember);
  const [copied, setCopied] = useState(false);
  const [role, setRole] = useState<"editor" | "viewer">("editor");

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
        <h2 className="text-section-title">Invite someone</h2>
        <p className="text-meta text-fg-2">They sign in with Google using this email address.</p>
      </div>
      <form {...form} noValidate className="flex flex-col gap-3">
        <input type="hidden" name="slug" value={slug} />
        <Field label="Email">
          <input name="email" type="email" autoComplete="off" placeholder="sam@acmedental.co.uk" className={inputClass} />
        </Field>
        <div className="flex flex-col gap-1.5">
          <span className="text-ui font-medium">Role</span>
          <Segmented
            name="role"
            aria-label="Role"
            value={role}
            onValueChange={(v) => setRole(v as "editor" | "viewer")}
            options={[
              { value: "editor", label: "Editor" },
              { value: "viewer", label: "Viewer" },
            ]}
          />
          <span className="text-meta text-fg-2">{role === "editor" ? "Can approve work." : "Can look, not change."}</span>
        </div>
        <ErrorText>{state?.error}</ErrorText>
        <SubmitButton>Create invite</SubmitButton>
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
