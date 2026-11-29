"use client";

import { useActionState } from "react";
import type { FormState } from "@/app/actions";
import { removeAiKeyAction, saveAiKeyAction, setAiCapAction } from "@/app/ai-actions";
import { Button, ErrorText, Field, inputClass } from "@/components/ui";
import { OWN_KEY_PROVIDERS, type OwnKeyProvider } from "@/lib/ai-features";

function Status({ state }: { state: FormState }) {
  if (state?.error) return <ErrorText>{state.error}</ErrorText>;
  if (state?.ok) return <p className="text-xs text-sage" role="status">{state.ok}</p>;
  return null;
}

export function OwnKeyForm({ slug, current }: { slug: string; current: { provider: OwnKeyProvider; last4: string | null } | null }) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveAiKeyAction, undefined);
  const [removeState, remove, removing] = useActionState<FormState, FormData>(removeAiKeyAction, undefined);
  return (
    <div className="flex flex-col gap-3">
      {current ? (
        <form action={remove} className="flex flex-wrap items-center gap-3">
          <input type="hidden" name="slug" value={slug} />
          <p className="text-[13px]">
            Using your own {OWN_KEY_PROVIDERS[current.provider].label} key{current.last4 ? <> ending <span className="font-mono">{current.last4}</span></> : null}.
          </p>
          <Button type="submit" size="sm" variant="secondary" disabled={removing}>{removing ? "Removing…" : "Remove key"}</Button>
          <Status state={removeState} />
        </form>
      ) : null}
      <form action={action} className="flex flex-col gap-3">
        <input type="hidden" name="slug" value={slug} />
        <div className="grid gap-3 sm:grid-cols-[200px_1fr]">
          <Field label="Provider">
            <select name="provider" defaultValue={current?.provider ?? "ai_anthropic"} className={inputClass}>
              {(Object.keys(OWN_KEY_PROVIDERS) as OwnKeyProvider[]).map((p) => <option key={p} value={p}>{OWN_KEY_PROVIDERS[p].label}</option>)}
            </select>
          </Field>
          <Field label={current ? "Replace with a new key" : "API key"} hint="Checked once with a free request, then stored encrypted. Never shown again.">
            <input name="key" type="password" required autoComplete="off" spellCheck={false} placeholder="sk-…" className={inputClass} />
          </Field>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" size="sm" disabled={pending}>{pending ? "Checking…" : "Save key"}</Button>
          <Status state={state} />
        </div>
      </form>
    </div>
  );
}

export function DailyCapForm({ slug, cap, isDefault, defaultCap }: { slug: string; cap: number; isDefault: boolean; defaultCap: number }) {
  const [state, action, pending] = useActionState<FormState, FormData>(setAiCapAction, undefined);
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="slug" value={slug} />
      <Field label="Daily AI limit, in credits" hint={`Counts every AI run, including runs on your own key. Leave empty for the default (${defaultCap}). 0 turns AI off.`}>
        <input name="cap" inputMode="numeric" pattern="[0-9]*" defaultValue={isDefault ? "" : String(cap)} placeholder={String(defaultCap)} className={`${inputClass} max-w-40`} />
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" variant="secondary" disabled={pending}>{pending ? "Saving…" : "Save limit"}</Button>
        <Status state={state} />
      </div>
    </form>
  );
}
