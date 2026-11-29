import type { Metadata } from "next";
import { Suspense } from "react";
import { Card, Field, Pill, inputClass, textareaClass } from "@/components/ui";
import { getSettings } from "@/lib/admin";
import { saveSetting } from "@/app/admin-actions";
import { ActionForm } from "../action-form";
import { when } from "../format";
import { isOwner } from "../gate";
import { LoadError, PageHeader, PageSkeleton } from "../shell";

export const metadata: Metadata = { title: "Settings" };

const DESCRIPTIONS: Record<string, string> = {
  bootstrap_admin_emails: "Emails that may claim the first owner seat while there are no admins.",
  signups_open: "Whether new people can sign up.",
  monthly_credits: "Credits each plan gets every month.",
};

export default function AdminSettings() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <SettingsContent />
    </Suspense>
  );
}

async function SettingsContent() {
  let settings;
  try {
    settings = await getSettings();
  } catch (e) {
    return <LoadError message={(e as Error).message} />;
  }
  const owner = await isOwner();

  return (
    <>
      <PageHeader title="Settings" subtitle="Plan limits and switches for the whole platform. Values are JSON." />
      <div className="grid items-start gap-6 p-6 lg:grid-cols-[1fr_340px]">
        <div className="flex min-w-0 flex-col gap-3">
          {settings.map((s) => {
            const isBool = typeof s.value === "boolean";
            return (
              <Card key={s.key} className="flex flex-col gap-3 p-4 hover:border-line-2">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-mono text-[13px] font-medium">{s.key}</p>
                    {DESCRIPTIONS[s.key] ? <p className="text-xs text-fg-3">{DESCRIPTIONS[s.key]}</p> : null}
                  </div>
                  <p className="text-xs text-fg-3">
                    {s.updated_by_email ? `Changed by ${s.updated_by_email}, ` : ""}{when(s.updated_at)}
                  </p>
                </div>
                {isBool ? (
                  <div className="flex items-center justify-between gap-3">
                    {s.value ? <Pill tone="good">On</Pill> : <Pill>Off</Pill>}
                    {owner ? (
                      <ActionForm action={saveSetting} inline size="sm" variant="secondary" submit={s.value ? "Turn off" : "Turn on"} pending="Saving…">
                        <input type="hidden" name="key" value={s.key} />
                        <input type="hidden" name="value" value={s.value ? "false" : "true"} />
                      </ActionForm>
                    ) : null}
                  </div>
                ) : owner ? (
                  <ActionForm action={saveSetting} variant="secondary" size="sm" submit="Save" pending="Saving…" className="[&>button]:self-end">
                    <input type="hidden" name="key" value={s.key} />
                    <textarea name="value" defaultValue={JSON.stringify(s.value, null, 2)} spellCheck={false} className={`${textareaClass} font-mono text-xs`} rows={Math.min(12, JSON.stringify(s.value, null, 2).split("\n").length + 1)} />
                  </ActionForm>
                ) : (
                  <pre className="overflow-x-auto rounded-md bg-surface-2 p-3 font-mono text-xs text-fg-2">{JSON.stringify(s.value, null, 2)}</pre>
                )}
              </Card>
            );
          })}
        </div>
        {owner ? (
          <Card className="p-4">
            <p className="mb-1 text-[13px] font-medium">Add a setting</p>
            <p className="mb-3 text-xs text-fg-3">Saving an existing name replaces its value.</p>
            <ActionForm action={saveSetting} submit="Save setting" pending="Saving…">
              <Field label="Name" hint="Lowercase letters, numbers and underscores.">
                <input name="key" required pattern="[a-z][a-z0-9_]{0,62}" placeholder="max_seats_per_plan" className={`${inputClass} font-mono`} />
              </Field>
              <Field label="Value (JSON)">
                <textarea name="value" required placeholder='{"pro": 10}' spellCheck={false} className={`${textareaClass} font-mono text-xs`} />
              </Field>
            </ActionForm>
          </Card>
        ) : (
          <Card className="p-4">
            <p className="text-[13px] text-fg-2">Only platform owners can change settings.</p>
          </Card>
        )}
      </div>
    </>
  );
}
