import type { Metadata } from "next";
import { Fragment, Suspense } from "react";
import { Field, PageHeader, PageSkeleton, Section, inputClass } from "@/components/ui";
import { getSettings, type PlatformSetting } from "@/lib/admin";
import { PLANS } from "@/lib/plans";
import { saveSetting } from "@/app/admin-actions";
import { ActionForm } from "../action-form";
import { when } from "../format";
import { isOwner } from "../gate";
import { SendingLimitsForm } from "./limits-form";
import { LocalModelsPanel } from "./local-models";
import { CLIMBOS_LOCAL } from "@/lib/supabase/env";
import { RankFileControl } from "./rank-file";
import { rankFileState } from "../rank-file-actions";
import { BooleanSetting, EmailListSetting, NumberSetting, PlanNumbersSetting, SettingRow } from "./setting-fields";

export const metadata: Metadata = { title: "Settings" };

// Plain names and one line of help for the settings staff know. The raw key
// stays visible, small, for support.
const KNOWN: Record<string, { label: string; description: string; group: "access" | "allowances" | "sources" | "admins" }> = {
  signups_open: { label: "Anyone can sign up", description: "Off keeps climbOS invite-only: invitees, approved demo requests and allowed emails only.", group: "access" },
  outreach_managed_enabled: { label: "Managed outreach sending", description: "climbOS sending mailboxes beside each workspace's own Gmail or Outlook. On since the legal review (2026-12-01).", group: "access" },
  monthly_credits: { label: "Monthly credits per plan", description: "Credits each plan gets every month.", group: "allowances" },
  web_search_monthly_cap: {
    label: "Web searches a month",
    description: "Paid web searches per workspace each month, for every use: websites, LinkedIn, news signals and Find (Serper, Brave Search or DataForSEO). Cached answers don't count.",
    group: "allowances",
  },
  bettercontact_phone_cost_credits: { label: "Credits per phone number", description: "What one phone number found by BetterContact costs a workspace that turned phone lookups on.", group: "allowances" },
  source_dns_records: { label: "DNS records", description: "Tools a company uses, from its SPF and verification records. Free, no key.", group: "sources" },
  source_phone_numbers: { label: "Phone number checks", description: "Checks and formats every phone found, by the company's country (libphonenumber, on this server).", group: "sources" },
  source_rss_feeds: { label: "Blog and press feeds", description: "New posts on a company's own blog or newsroom become signals.", group: "sources" },
  source_wayback_machine: { label: "Wayback Machine", description: "History of a company's team, careers and pricing pages from the Internet Archive.", group: "sources" },
  source_certificate_logs: { label: "Certificate logs", description: "New subdomains (shop., careers., app.) from crt.sh certificate logs.", group: "sources" },
  source_government_contracts: { label: "Government contracts", description: "Contracts and grants a US or UK company won, from USAspending.gov and Contracts Finder.", group: "sources" },
  source_github: { label: "GitHub", description: "Public repositories, languages and activity of the GitHub account a company links from its site.", group: "sources" },
  source_hacker_news: { label: "Hacker News", description: "Show HN and Launch HN posts and \"Who is hiring?\" posts by a company.", group: "sources" },
  source_tenders_sam_gov: { label: "SAM.gov tenders", description: "Open US federal tenders matched to your offer, daily. Needs the SAM.gov key under API keys.", group: "sources" },
  source_tenders_ted: { label: "TED tenders", description: "Open EU tenders (Tenders Electronic Daily) that mention your offer, daily. Free, no key.", group: "sources" },
  source_tenders_find_a_tender: { label: "Find a Tender", description: "Open UK tenders from the Find a Tender service, daily. Free, no key.", group: "sources" },
  source_tenders_contracts_finder: { label: "Contracts Finder tenders", description: "Open UK opportunities below the Find a Tender thresholds, daily. Free, no key.", group: "sources" },
  source_financials: { label: "Reported financials", description: "Revenue, profit and assets as filed with the SEC (XBRL) and Companies House (inline XBRL accounts), weekly.", group: "sources" },
  source_team_pages: { label: "Team page changes", description: "Executives joining or leaving a company's own team page, weekly. Only roles are kept, never names.", group: "sources" },
  source_social_mentions: { label: "Reddit and LinkedIn mentions", description: "Public posts found through web search (titles, snippets and links only), within each workspace's daily search cap.", group: "sources" },
  source_compliance: { label: "Compliance and competitors", description: "Certifications, security.txt and cookie consent on a company's site, and your competitors named there, weekly.", group: "sources" },
  source_chrome_ux_report: { label: "Chrome UX Report", description: "Real visitors' Core Web Vitals in the growth plan, read once a day. Needs a Google key (Chrome UX Report or PageSpeed) under API keys.", group: "sources" },
  source_common_crawl: {
    label: "Common Crawl",
    description: "An archived copy of a company's site when it's down or blocks our reader, read page by page. Link ranks are separate, below.",
    group: "sources",
  },
  bootstrap_admin_emails: { label: "First admin emails", description: "Emails that may claim the first owner seat while there are no admins.", group: "admins" },
};

// Edited in the Sending limits card (and on the Directory page), so not listed twice.
const ELSEWHERE = new Set(["source_common_crawl_ranks", "journey_daily_cap", "outreach_daily_default", "outreach_daily_max", "quiet_hours_default", "directory_enabled", "directory_monthly_reveal_cap", "local_models"]);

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
  const group = (g: "access" | "allowances" | "sources" | "admins") => listed.filter((s) => KNOWN[s.key]?.group === g);
  const other = listed.filter((s) => !KNOWN[s.key]);
  const groups = [
    { id: "access", title: "Access and sending", rows: group("access") },
    { id: "allowances", title: "Credits and allowances", rows: group("allowances") },
    { id: "sources", title: "Free data sources", rows: group("sources") },
    { id: "admins", title: "Admins", rows: group("admins") },
    { id: "other", title: "Other settings", rows: other },
  ].filter((g) => g.rows.length);

  return (
    <div className="grid items-start gap-section p-gutter lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="flex min-w-0 flex-col gap-section">
        {owner ? null : <p className="text-ui text-fg-2">Only platform owners can change settings.</p>}
        {CLIMBOS_LOCAL && !groups.some((g) => g.id === "sources") ? (
          <Section title="Local AI models" description="Small models on this Mac read team pages, titles, industries and news where the rules fall short." card flush>
            <LocalModelsPanel />
          </Section>
        ) : null}
        {groups.map((g) => (
          <Fragment key={g.id}>
            <Section title={g.title} card flush>
              <Rows settings={g.rows} owner={owner} />
              {g.id === "sources" ? (
                <div className="border-t border-line">
                  <RankFileControl initial={rankFile} canChange={owner} />
                </div>
              ) : null}
            </Section>
            {/* Right after the free data sources: the Mac app's local models and their step switches. */}
            {g.id === "sources" && CLIMBOS_LOCAL ? (
              <Section title="Local AI models" description="Small models on this Mac read team pages, titles, industries and news where the rules fall short." card flush>
                <LocalModelsPanel />
              </Section>
            ) : null}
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
