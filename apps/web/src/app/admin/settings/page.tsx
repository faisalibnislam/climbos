import type { Metadata } from "next";
import { Suspense } from "react";
import { Card, Field, Pill, inputClass, textareaClass } from "@/components/ui";
import { getSettings } from "@/lib/admin";
import { saveSetting } from "@/app/admin-actions";
import { SendingLimitsForm } from "./limits-form";
import { ActionForm } from "../action-form";
import { when } from "../format";
import { isOwner } from "../gate";
import { LoadError, PageHeader, PageSkeleton } from "../shell";

export const metadata: Metadata = { title: "Settings" };

// Friendly names for known settings. The key stays visible, small, for support.
const LABELS: Record<string, { label: string; description: string }> = {
  bootstrap_admin_emails: { label: "First admin emails", description: "Emails that may claim the first owner seat while there are no admins." },
  web_search_monthly_cap: { label: "Web searches a month", description: "LinkedIn lookups by web search each workspace may run per month (needs a Serper or Brave Search key under API keys)." },
  signups_open: { label: "New sign-ups", description: "true lets anyone sign up. false (invite-only): only people invited to a workspace, approved demo requests and allowed emails (Demo requests page)." },
  monthly_credits: { label: "Monthly credits per plan", description: "Credits each plan gets every month." },
};

// These are edited in the Sending limits card (and the Directory page), so they aren't listed twice.
const LIMIT_KEYS = new Set([
  "journey_daily_cap", "outreach_daily_default", "outreach_daily_max", "quiet_hours_default",
  "directory_enabled", "directory_monthly_reveal_cap",
]);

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
      <PageHeader title="Settings" subtitle="Switches and limits for the whole platform. Sending limits have their own card." />
      <div className="grid items-start gap-6 p-6 lg:grid-cols-[1fr_340px]">
        <div className="flex min-w-0 flex-col gap-3">
          {settings.filter((s) => !LIMIT_KEYS.has(s.key)).map((s) => {
            const known = LABELS[s.key];
            const isBool = typeof s.value === "boolean";
            return (
              <Card key={s.key} className="flex flex-col gap-3 p-4 hover:border-line-2">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[13px] font-medium">
                      {known?.label ?? s.key}
                      {known ? <span className="ml-2 font-mono text-[11px] font-normal text-fg-2">{s.key}</span> : null}
                    </p>
                    {known ? <p className="text-xs text-fg-2">{known.description}</p> : null}
                  </div>
                  <p className="text-xs text-fg-2">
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
          <div className="flex flex-col gap-4">
          <SendingLimitsForm
            limits={{
              journeyDailyCap: numberSetting(settings, "journey_daily_cap", 50),
              outreachDailyDefault: numberSetting(settings, "outreach_daily_default", 10),
              outreachDailyMax: numberSetting(settings, "outreach_daily_max", 100),
              quiet: quietSetting(settings),
            }}
          />
          <Card className="p-4">
            <p className="mb-1 text-[13px] font-medium">Add a setting</p>
            <p className="mb-3 text-xs text-fg-2">Saving an existing name replaces its value.</p>
            <ActionForm action={saveSetting} submit="Save setting" pending="Saving…">
              <Field label="Name" hint="Lowercase letters, numbers and underscores.">
                <input name="key" required pattern="[a-z][a-z0-9_]{0,62}" placeholder="max_seats_per_plan" className={`${inputClass} font-mono`} />
              </Field>
              <Field label="Value" hint='Written as JSON: a number, true or false, "text" in quotes, or an object.'>
                <textarea name="value" required placeholder='{"pro": 10}' spellCheck={false} className={`${textareaClass} font-mono text-xs`} />
              </Field>
            </ActionForm>
          </Card>
          </div>
        ) : (
          <Card className="p-4">
            <p className="text-[13px] text-fg-2">Only platform owners can change settings.</p>
          </Card>
        )}
      </div>
    </>
  );
}

function numberSetting(settings: { key: string; value: unknown }[], key: string, fallback: number): number {
  const v = settings.find((s) => s.key === key)?.value;
  return typeof v === "number" ? v : fallback;
}

function quietSetting(settings: { key: string; value: unknown }[]): { start: number; end: number } {
  const v = settings.find((s) => s.key === "quiet_hours_default")?.value as { start?: unknown; end?: unknown } | undefined;
  return { start: typeof v?.start === "number" ? v.start : 21, end: typeof v?.end === "number" ? v.end : 8 };
}
