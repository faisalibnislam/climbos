import type { Metadata } from "next";
import { Suspense } from "react";
import { Card, EmptyState, Field, Pill, inputClass } from "@/components/ui";
import { listSecrets } from "@/lib/admin";
import { addSecret, rotateSecret, setSecretActive } from "@/app/admin-actions";
import { ActionForm } from "../action-form";
import { PROVIDERS, providerLabel } from "../constants";
import { day } from "../format";
import { isOwner } from "../gate";
import { IconKey } from "../icons";
import { LoadError, PageHeader, PageSkeleton } from "../shell";

export const metadata: Metadata = { title: "API keys" };

export default function AdminKeys() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <KeysContent />
    </Suspense>
  );
}

async function KeysContent() {
  let keys;
  try {
    keys = await listSecrets();
  } catch (e) {
    return <LoadError message={(e as Error).message} />;
  }
  const owner = await isOwner();

  return (
    <>
      <PageHeader
        title="API keys"
        subtitle="Keys Climbos uses for AI and data providers. They're encrypted before they reach the database, and only the last four characters show here."
      />
      <div className="grid items-start gap-6 p-6 lg:grid-cols-[1fr_340px]">
        <Card className="overflow-hidden">
          {keys.length === 0 ? (
            <EmptyState icon={<IconKey />} title="No keys yet" body={owner ? "Add the first provider key with the form." : "A platform owner adds keys here."} />
          ) : (
            <ul>
              {keys.map((k) => (
                <li key={k.id} className="flex flex-col gap-3 border-b border-line px-4 py-3 last:border-0 hover:bg-hover">
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="min-w-0 flex-1 basis-48">
                      <p className="flex items-center gap-2 text-[13px] font-medium">
                        {providerLabel(k.provider)} <span className="font-normal text-fg-2">· {k.label}</span>
                        {k.active ? <Pill tone="good">On</Pill> : <Pill>Off</Pill>}
                      </p>
                      <p className="text-xs text-fg-3">
                        <span className="font-mono">••••{k.last4}</span> · Added {day(k.created_at)}
                        {k.added_by_email ? ` by ${k.added_by_email}` : ""}
                        {k.rotated_at ? ` · Replaced ${day(k.rotated_at)}` : ""}
                      </p>
                    </div>
                    {owner ? (
                      <ActionForm
                        action={setSecretActive}
                        inline
                        size="sm"
                        variant={k.active ? "danger" : "secondary"}
                        submit={k.active ? "Turn off" : "Turn on"}
                        pending="Saving…"
                        confirm={k.active ? `Turn off the ${providerLabel(k.provider)} key "${k.label}"? Anything using it stops working.` : undefined}
                      >
                        <input type="hidden" name="id" value={k.id} />
                        <input type="hidden" name="active" value={k.active ? "false" : "true"} />
                      </ActionForm>
                    ) : null}
                  </div>
                  {owner ? (
                    <details className="group/rotate">
                      <summary className="w-fit cursor-pointer list-none rounded-md px-1.5 py-0.5 text-xs text-fg-3 hover:bg-surface hover:text-fg">
                        Replace this key
                      </summary>
                      <ActionForm action={rotateSecret} inline size="sm" variant="secondary" submit="Replace" pending="Replacing…" className="mt-2 justify-start">
                        <input type="hidden" name="id" value={k.id} />
                        <input name="key" type="password" autoComplete="off" required placeholder="Paste the new key" className={`${inputClass} h-7 max-w-xs flex-1 font-mono text-xs`} />
                      </ActionForm>
                    </details>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </Card>

        {owner ? (
          <Card className="p-4">
            <p className="mb-1 text-[13px] font-medium">Add a key</p>
            <p className="mb-3 text-xs text-fg-3">The newest key that&apos;s on is the one Climbos uses for each provider.</p>
            <ActionForm action={addSecret} submit="Save key" pending="Saving…">
              <Field label="Provider">
                <select name="provider" className={inputClass} defaultValue="anthropic">
                  {PROVIDERS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
                </select>
              </Field>
              <Field label="Label">
                <input name="label" required maxLength={80} placeholder="Production" className={inputClass} />
              </Field>
              <Field label="Key" hint="Encrypted on the server before it's stored. You can't view it again.">
                <input name="key" type="password" autoComplete="off" required className={`${inputClass} font-mono`} />
              </Field>
            </ActionForm>
          </Card>
        ) : (
          <Card className="p-4">
            <p className="text-[13px] text-fg-2">Only platform owners can add, replace or turn off keys.</p>
          </Card>
        )}
      </div>
    </>
  );
}
