"use client";

import { useActionState } from "react";
import type { FormState } from "@/app/actions";
import { resolveOutreachSend } from "@/app/hold-actions";
import { Button } from "@/components/ui";

export function SendCheck({ slug, itemId, canEdit }: { slug: string; itemId: string; canEdit: boolean }) {
  const [state, resolve, saving] = useActionState<FormState, FormData>(resolveOutreachSend, undefined);
  return (
    <div className="mt-1.5 flex max-w-64 flex-col gap-1.5">
      <p className="text-xs text-amber">We couldn&apos;t confirm this email was sent. Check your Sent folder.</p>
      {canEdit ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {(["yes", "no"] as const).map((v) => (
            <form key={v} action={resolve}>
              <input type="hidden" name="slug" value={slug} />
              <input type="hidden" name="item_id" value={itemId} />
              <input type="hidden" name="was_sent" value={v} />
              <Button type="submit" size="sm" variant="secondary" disabled={saving}>
                {v === "yes" ? "It was sent" : "It wasn't sent"}
              </Button>
            </form>
          ))}
        </div>
      ) : null}
      {state?.error ? <p className="text-xs text-red">{state.error}</p> : null}
    </div>
  );
}
