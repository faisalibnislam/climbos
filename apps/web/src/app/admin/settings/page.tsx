import type { Metadata } from "next";
import { Fragment, Suspense } from "react";
import { ButtonLink, Field, PageHeader, PageSkeleton, Section, inputClass } from "@/components/ui";
import { getSettings, type PlatformSetting } from "@/lib/admin";
import { PLANS } from "@/lib/plans";
import { saveSetting } from "@/app/admin-actions";
import { ActionForm } from "../action-form";
import { when } from "../format";
import { isOwner } from "../gate";
import { SendingLimitsForm } from "./limits-form";
import { CLIMBOS_LOCAL } from "@/lib/supabase/env";
import { RankFileControl } from "./rank-file";
import { rankFileState } from "../rank-file-actions";
import { BooleanSetting, EmailListSetting, NumberSetting, PlanNumbersSetting, SettingRow } from "./setting-fields";
import { DATA_SOURCE_SETTINGS } from "@/lib/data-sources";

export const metadata: Metadata = { title: "Settings" };

// Plain names and one line of help for the settings staff know. The raw key
// stays visible, small, for support.
const KNOWN: Record<string, { label: string; description: string; group: "access" | "allowances" | "admins" }> = {
  signups_open: { label: "Anyone can sign up", description: "Off keeps climbOS invite-only: invitees, approved demo requests and allowed emails only.", group: "access" },
  outreach_managed_enabled: { label: "Managed outreach sending", description: "climbOS sending mailboxes beside each workspace's own Gmail or Outlook. On since the legal review (2026-12-01).", group: "access" },
  monthly_credits: { label: "Monthly credits per plan", description: "Credits each plan gets every month.", group: "allowances" },
  web_search_monthly_cap: {
    label: "Web searches a month",
    description: "Paid web searches per workspace each month, for every use: websites, LinkedIn, news signals and Find (Serper, Brave Search or DataForSEO). Cached answers don't count.",
    group: "allowances",
  },
  bettercontact_phone_cost_credits: { label: "Credits per phone number", description: "What one phone number found by BetterContact costs a workspace that turned phone lookups on.", group: "allowances" },
  bootstrap_admin_emails: { label: "First admin emails", description: "Emails that may claim the first owner seat while there are no admins.", group: "admins" },
};

// Edited in the Sending limits card, on the Directory page, and every source's switch and cap in
// Admin › Data sources (the one list of source switches), so not listed twice.
const ELSEWHERE = new Set([
  "source_common_crawl_ranks",
  "journey_daily_cap",
  "outreach_daily_default",
  "outreach_daily_max",
  "quiet_hours_default",
  "directory_enabled",
  "directory_monthly_reveal_cap",
  "local_models",
  ...DATA_SOURCE_SETTINGS,
]);

const MANAGED_ON = {
  title: "Turn on managed outreach sending?",
  body: "Workspaces can then add climbOS sending mailboxes beside their own Gmail or Outlook. Every campaign still needs a person's approval.",
  confirmLabel: "Turn on",
  destructive: false,
};

export default function AdminSettings() {
  return (
    <>
      <PageHeader title="Settings" description="Switches and limits for the whole platform." />
      <Suspense fallback={<PageSkeleton tiles={0} rows={6} />}>
        <SettingsContent />
      </Suspense>
    </>
  );
}

const changedLine = (s: PlatformSetting) => `Changed ${when(s.updated_at)}${s.updated_by_email ? ` by ${s.updated_by_email}` : ""}`;
const isNumberMap = (v: unknown): v is Record<string, number> =>
  Boolean(v) && typeof v === "object" && !Array.isArray(v) && Object.values(v as object).every((x) => typeof x === "number");
const isStringList = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** The typed editor for one setting, or null when it has no typed editor (shown as JSON instead). */
function editorFor(s: PlatformSetting, owner: boolean) {
  const label = KNOWN[s.key]?.label ?? s.key;
  if (typeof s.value === "boolean") {
    return <BooleanSetting settingKey={s.key} value={s.value} label={label} disabled={!owner} confirmOn={s.key === "outreach_managed_enabled" ? MANAGED_ON : undefined} />;
  }
  if (typeof s.value === "number" && Number.isInteger(s.value)) return <NumberSetting settingKey={s.key} value={s.value} label={label} disabled={!owner} />;
  if (s.key === "monthly_credits" && isNumberMap(s.value)) {
    return <PlanNumbersSetting settingKey={s.key} value={s.value} plans={PLANS.map((p) => ({ id: p.id, name: p.name }))} disabled={!owner} />;
  }
  if (s.key === "bootstrap_admin_emails" && isStringList(s.value)) return <EmailListSetting settingKey={s.key} value={s.value} disabled={!owner} />;
  return null;
}

function Rows({ settings, owner }: { settings: PlatformSetting[]; owner: boolean }) {
  return (
    <div className="flex flex-col divide-y divide-line">
      {settings.map((s) => {
        const known = KNOWN[s.key];
        const editor = editorFor(s, owner);
        const inline = typeof s.value === "boolean" || typeof s.value === "number";
        return (
          <SettingRow
            key={s.key}
            settingKey={s.key}
            label={known?.label ?? s.key}
            description={known?.description ?? (owner ? "No typed editor. Save a new value with Add a setting, under the same name." : "No typed editor.")}
            changed={changedLine(s)}
            control={inline ? editor : null}
          >
            {inline ? null : editor ?? <pre className="overflow-x-auto rounded-chip bg-surface-2 p-3 font-mono text-code text-fg-2">{JSON.stringify(s.value, null, 2)}</pre>}
          </SettingRow>
        );
      })}
    </div>
  );
}

async function SettingsContent() {
  // A failure throws to admin/error.tsx.
  const [settings, owner, rankFile] = await Promise.all([getSettings(), isOwner(), rankFileState()]);
  const listed = settings.filter((s) => !ELSEWHERE.has(s.key));
  const group = (g: "access" | "allowances" | "admins") => listed.filter((s) => KNOWN[s.key]?.group === g);
  const other = listed.filter((s) => !KNOWN[s.key]);
  const groups = [
    { id: "access", title: "Access and sending", rows: group("access") },
    { id: "allowances", title: "Credits and allowances", rows: group("allowances") },
    { id: "admins", title: "Admins", rows: group("admins") },
    { id: "other", title: "Other settings", rows: other },
  ].filter((g) => g.rows.length);
  // Source switches live only in Admin › Data sources; this card points there and keeps Common Crawl's rank file.
  const sources = (
    <Fragment key="sources">
      <Section title="Data sources" card flush>
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-4">
          <p className="min-w-0 flex-1 basis-64 text-ui text-fg-2">Every source&apos;s switch, key, monthly cap and Run now are in Data sources.</p>
          <ButtonLink href="/admin/sources" variant="secondary" size="sm">
            Open Data sources
          </ButtonLink>
        </div>
        <div className="border-t border-line">
          <RankFileControl initial={rankFile} canChange={owner} />
        </div>
      </Section>
      {/* Right after the data sources: the Mac app's local models have their own page (Admin › Local AI models). */}
      {CLIMBOS_LOCAL ? (
        <Section title="Local AI models" card flush>
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-4">
            <p className="min-w-0 flex-1 basis-64 text-ui text-fg-2">Models, updates, step switches and cloud fallback are in Local AI models.</p>
            <ButtonLink href="/admin/models" variant="secondary" size="sm">
              Open Local AI models
            </ButtonLink>
          </div>
        </Section>
      ) : null}
    </Fragment>
  );
  // The card sits where the free data sources list used to be: after access and allowances.
  let sourcesAfter = -1;
  groups.forEach((g, i) => {
    if (g.id === "access" || g.id === "allowances") sourcesAfter = i;
  });

  return (
    <div className="grid items-start gap-section p-gutter lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="flex min-w-0 flex-col gap-section">
        {owner ? null : <p className="text-ui text-fg-2">Only platform owners can change settings.</p>}
        {sourcesAfter < 0 ? sources : null}
        {groups.map((g, i) => (
          <Fragment key={g.id}>
            <Section title={g.title} card flush>
              <Rows settings={g.rows} owner={owner} />
            </Section>
            {i === sourcesAfter ? sources : null}
          </Fragment>
        ))}
      </div>
      {owner ? (
        <div className="flex flex-col gap-3">
          <SendingLimitsForm
            limits={{
              journeyDailyCap: numberSetting(settings, "journey_daily_cap", 50),
              outreachDailyDefault: numberSetting(settings, "outreach_daily_default", 10),
              outreachDailyMax: numberSetting(settings, "outreach_daily_max", 100),
              quiet: quietSetting(settings),
            }}
          />
          <Section title="Add a setting" description="For a new key. Saving an existing name replaces its value." card>
            <ActionForm action={saveSetting} submit="Save setting" pending="Saving…" variant="secondary">
              <Field label="Name" hint="Lowercase letters, numbers and underscores.">
                <input name="key" required pattern="[a-z][a-z0-9_]{0,62}" placeholder="max_seats_per_plan" className={`${inputClass} font-mono`} />
              </Field>
              <Field label="Value" hint='JSON: a number, true or false, "text" in quotes, or an object.'>
                <input name="value" required placeholder='{"pro": 10}' spellCheck={false} autoComplete="off" className={`${inputClass} font-mono`} />
              </Field>
            </ActionForm>
          </Section>
        </div>
      ) : null}
    </div>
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
