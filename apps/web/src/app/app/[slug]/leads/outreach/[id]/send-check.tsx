"use client";

import type { FormState } from "@/app/actions";
import { resolveOutreachSend } from "@/app/hold-actions";
import { useActionForm, FormMessage } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";

export function SendCheck({ slug, itemId, canEdit }: { slug: string; itemId: string; canEdit: boolean }) {
  const { state, form } = useActionForm<FormState>(resolveOutreachSend);
  return (
    <div className="mt-1.5 flex max-w-64 flex-col gap-1.5">
      <p className="text-xs text-amber">We couldn&apos;t confirm this email was sent. Check your Sent folder.</p>
      {canEdit ? (
        // One form: the button pressed sends was_sent.
        <form {...form} className="flex flex-wrap items-center gap-1.5">
          <input type="hidden" name="slug" value={slug} />
          <input type="hidden" name="item_id" value={itemId} />
          {(["yes", "no"] as const).map((v) => (
            <SubmitButton key={v} name="was_sent" value={v} size="sm" variant="secondary">
              {v === "yes" ? "It was sent" : "It wasn't sent"}
            </SubmitButton>
          ))}
        </form>
      ) : null}
      <FormMessage state={{ error: state?.error }} />
    </div>
  );
}
