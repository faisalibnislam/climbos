"use client";

import { useActionState } from "react";
import { connectBluesky } from "@/app/social-actions";
import type { FormState } from "@/app/actions";
import { Button, inputClass } from "@/components/ui";

export function BlueskyForm({ slug }: { slug: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(connectBluesky, undefined);
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="slug" value={slug} />
      <div className="flex flex-wrap gap-2">
        <label className="flex min-w-48 flex-1 flex-col gap-1 text-xs text-fg-2">
          Handle
          <input name="handle" required autoComplete="off" spellCheck={false} placeholder="acme.bsky.social" className={inputClass} />
        </label>
        <label className="flex min-w-48 flex-1 flex-col gap-1 text-xs text-fg-2">
          App password
          <input name="app_password" type="password" required autoComplete="new-password" placeholder="xxxx-xxxx-xxxx-xxxx" className={inputClass} />
        </label>
      </div>
      <p className="text-xs text-fg-3">
        Use an app password (Bluesky → Settings → Privacy and security → App passwords), never your account password. climbOS checks it with Bluesky, then stores it encrypted.
      </p>
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" disabled={pending}>{pending ? "Checking…" : "Connect Bluesky"}</Button>
        {state?.ok ? <span className="text-xs text-sage">{state.ok}</span> : null}
        {state?.error ? <span className="text-xs text-red">{state.error}</span> : null}
      </div>
    </form>
  );
}
