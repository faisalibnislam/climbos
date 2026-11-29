"use client";

import { useActionState, useState } from "react";
import {
  createApiKey,
  createWebhookEndpoint,
  revealWebhookSecret,
  sendTestWebhook,
  type DevFormState,
} from "@/app/developer-actions";
import { Button, Card, ErrorText, Field, inputClass } from "@/components/ui";

function CopyField({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }
  return (
    <div className="flex gap-2">
      <input readOnly aria-label={label} value={value} className={`${inputClass} font-mono text-xs`} onFocus={(e) => e.currentTarget.select()} />
      <Button type="button" variant="secondary" onClick={copy}>{copied ? "Copied" : "Copy"}</Button>
    </div>
  );
}

export function SecretBox({ state }: { state: DevFormState }) {
  if (!state?.secret) return null;
  return (
    <div className="flex flex-col gap-2 rounded-md bg-lime-soft p-3">
      {state.ok ? <p className="text-xs text-sage">{state.ok}</p> : null}
      <CopyField value={state.secret} label="Secret" />
    </div>
  );
}

export function CreateKeyForm({ slug, scopes }: { slug: string; scopes: { value: string; label: string }[] }) {
  const [state, action, pending] = useActionState<DevFormState, FormData>(createApiKey, undefined);
  return (
    <Card className="flex h-fit flex-col gap-4 p-4">
      <div>
        <p className="text-[13px] font-medium">Create an API key</p>
        <p className="text-xs text-fg-3">Keys act on this workspace only. You see the key once.</p>
      </div>
      <form action={action} className="flex flex-col gap-3">
        <input type="hidden" name="slug" value={slug} />
        <Field label="Name">
          <input name="name" required maxLength={80} placeholder="Zapier, Claude, our CRM sync" className={inputClass} />
        </Field>
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1.5 text-[13px] font-medium">Permissions</legend>
          {scopes.map((s) => (
            <label key={s.value} className="flex items-start gap-2 rounded-md px-1 py-0.5 text-[13px] hover:bg-hover">
              <input type="checkbox" name="scopes" value={s.value} defaultChecked={s.value === "read"} className="mt-0.5 accent-leaf" />
              <span>
                <span className="font-mono text-xs">{s.value}</span>
                <span className="block text-xs text-fg-3">{s.label}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <Field label="Expires">
          <select name="expires" defaultValue="" className={inputClass}>
            <option value="">Never</option>
            <option value="30">In 30 days</option>
            <option value="90">In 90 days</option>
            <option value="365">In a year</option>
          </select>
        </Field>
        <ErrorText>{state?.error}</ErrorText>
        <Button type="submit" disabled={pending}>{pending ? "Creating…" : "Create key"}</Button>
      </form>
      <SecretBox state={state} />
    </Card>
  );
}

export function CreateEndpointForm({ slug, events }: { slug: string; events: { value: string; label: string }[] }) {
  const [state, action, pending] = useActionState<DevFormState, FormData>(createWebhookEndpoint, undefined);
  return (
    <Card className="flex h-fit flex-col gap-4 p-4">
      <div>
        <p className="text-[13px] font-medium">Add a webhook endpoint</p>
        <p className="text-xs text-fg-3">climbOS POSTs signed JSON to this address when things happen.</p>
      </div>
      <form action={action} className="flex flex-col gap-3">
        <input type="hidden" name="slug" value={slug} />
        <Field label="Address">
          <input name="url" type="url" required placeholder="https://example.com/webhooks/climbos" className={inputClass} />
        </Field>
        <Field label="Description" hint="Optional.">
          <input name="description" maxLength={200} placeholder="CRM sync" className={inputClass} />
        </Field>
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1.5 text-[13px] font-medium">Events</legend>
          {events.map((e) => (
            <label key={e.value} className="flex items-start gap-2 rounded-md px-1 py-0.5 text-[13px] hover:bg-hover">
              <input type="checkbox" name="events" value={e.value} defaultChecked className="mt-0.5 accent-leaf" />
              <span>
                <span className="font-mono text-xs">{e.value}</span>
                <span className="block text-xs text-fg-3">{e.label}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <ErrorText>{state?.error}</ErrorText>
        <Button type="submit" disabled={pending}>{pending ? "Adding…" : "Add endpoint"}</Button>
      </form>
      <SecretBox state={state} />
    </Card>
  );
}

export function EndpointTools({ slug, id }: { slug: string; id: string }) {
  const [test, testAction, testing] = useActionState<DevFormState, FormData>(sendTestWebhook, undefined);
  const [secret, secretAction, loading] = useActionState<DevFormState, FormData>(revealWebhookSecret, undefined);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <form action={testAction}>
          <input type="hidden" name="slug" value={slug} />
          <input type="hidden" name="id" value={id} />
          <Button type="submit" size="sm" variant="secondary" disabled={testing}>{testing ? "Queuing…" : "Send test event"}</Button>
        </form>
        <form action={secretAction}>
          <input type="hidden" name="slug" value={slug} />
          <input type="hidden" name="id" value={id} />
          <Button type="submit" size="sm" variant="ghost" disabled={loading}>Show signing secret</Button>
        </form>
      </div>
      {test?.ok ? <p className="text-xs text-sage">{test.ok}</p> : null}
      <ErrorText>{test?.error ?? secret?.error}</ErrorText>
      {secret?.secret ? <CopyField value={secret.secret} label="Signing secret" /> : null}
    </div>
  );
}

export function Snippet({ code, label }: { code: string; label: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }
  return (
    <div className="relative">
      <pre aria-label={label} className="overflow-x-auto rounded-md border border-line bg-surface-2 p-3 pr-16 font-mono text-xs leading-relaxed text-fg">{code}</pre>
      <Button type="button" size="sm" variant="secondary" className="absolute right-2 top-2" onClick={copy}>{copied ? "Copied" : "Copy"}</Button>
    </div>
  );
}
