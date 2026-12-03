import type { Metadata } from "next";
import { Suspense } from "react";
import { DataTable, Disclosure, EmptyState, Field, PageHeader, PageSkeleton, Pill, Section, Select, inputClass, type Column } from "@/components/ui";
import { listSecrets, type AdminSecret } from "@/lib/admin";
import { addSecret, rotateSecret, setSecretActive } from "@/app/admin-actions";
import { ActionForm } from "../action-form";
import { PROVIDERS, providerLabel } from "../constants";
import { day, num } from "../format";
import { isOwner } from "../gate";
import { Primary } from "../shell";
import { IconKey } from "@/components/icons";

export const metadata: Metadata = { title: "API keys" };

export default function AdminKeys() {
  return (
    <>
      <PageHeader title="API keys" description="AI and data provider keys, stored encrypted. Only the last four characters show." />
      <Suspense fallback={<PageSkeleton tiles={0} rows={4} />}>
        <KeysContent />
      </Suspense>
    </>
  );
}

async function KeysContent() {
  // A failure throws to admin/error.tsx.
  const [keys, owner] = await Promise.all([listSecrets(), isOwner()]);

  const columns: Column<AdminSecret>[] = [
    {
      key: "key",
      header: "Key",
      cell: (k) => (
        <span className="flex min-w-0 flex-col gap-1">
          <Primary sub={<span className="font-mono">••••{k.last4}</span>} tags={k.active ? <Pill tone="good">On</Pill> : <Pill>Off</Pill>}>
            {providerLabel(k.provider)}, {k.label}
          </Primary>
          {owner ? (
            <Disclosure summary="Replace this key" summaryClassName="w-fit! rounded-chip px-1 text-meta font-normal text-fg-2 hover:bg-hover hover:text-fg">
              <ActionForm action={rotateSecret} inline size="sm" variant="secondary" submit="Replace" pending="Replacing…" className="mt-2 justify-start">
                <input type="hidden" name="id" value={k.id} />
                <input name="key" type="password" autoComplete="off" required placeholder="Paste the new key" aria-label="New key" className={`${inputClass} h-7 max-w-xs flex-1 font-mono text-meta`} />
              </ActionForm>
            </Disclosure>
          ) : null}
        </span>
      ),
    },
    { key: "added", header: "Added", priority: 2, cell: (k) => `${day(k.created_at)}${k.added_by_email ? `, by ${k.added_by_email}` : ""}` },
    { key: "rotated", header: "Replaced", priority: 3, cell: (k) => (k.rotated_at ? day(k.rotated_at) : null) },
  ];

  return (
    <div className="grid items-start gap-section p-gutter lg:grid-cols-[minmax(0,1fr)_320px]">
      <DataTable
        dense
        caption="Platform API keys"
        columns={columns}
        rows={keys}
        rowKey={(k) => k.id}
        count={keys.length ? `${num(keys.length)} ${keys.length === 1 ? "key" : "keys"}` : undefined}
        actions={(k) =>
          owner ? (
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
          ) : null
        }
        empty={<EmptyState icon={<IconKey />} title="No keys yet" body={owner ? "Add the first provider key with the form." : "An Owner or Admin adds keys here."} />}
      />

      {owner ? (
        <Section title="Add a key" description="The newest key that's on is the one climbOS uses for each provider." card>
          <ActionForm action={addSecret} submit="Save key" pending="Saving…" variant="secondary">
            <Field label="Provider">
              <Select name="provider" defaultValue="anthropic" options={PROVIDERS.map((p) => ({ value: p.value, label: p.label }))} />
            </Field>
            <Field label="Label">
              <input name="label" required maxLength={80} placeholder="Production" className={inputClass} />
            </Field>
            <Field
              label="Key"
              hint="Encrypted on the server before it's stored. You can't view it again. DataForSEO: login:password. Reacher: its address, a space, then its secret (https://climbos-reacher.fly.dev secret)."
            >
              <input name="key" type="password" autoComplete="off" required className={`${inputClass} font-mono`} />
            </Field>
          </ActionForm>
        </Section>
      ) : (
        <p className="text-ui text-fg-2">Only an Owner or Admin can add, replace or turn off keys.</p>
      )}
    </div>
  );
}
