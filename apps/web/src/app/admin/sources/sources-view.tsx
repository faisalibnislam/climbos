// Admin › Data sources' list: every source with its state, use, switch, key, Run now and terms, then the monthly
// and daily caps. Data comes from page.tsx; kept apart so it can be rendered in tests.

import { Disclosure, Pill, Section, inputClass } from "@/components/ui";
import type { AdminSecret, PlatformSetting } from "@/lib/admin";
import { AI_SPEND_CAPS, CREDIT_CAPS, DATA_SOURCES, GROUP_TITLE, RUN_TASK, STATE_LABEL, maskedKey, runBlocked, sourceState, type DataSource, type DataSourcesData, type SourceGroup, type SourceRun, type SourceState } from "@/lib/data-sources";
import { addSecret, rotateSecret } from "@/app/admin-actions";
import { ActionForm } from "../action-form";
import { num, when } from "../format";
import { BooleanSetting, NumberSetting } from "../settings/setting-fields";
import { MentionCapInput } from "./mention-cap";
import { RunNow, SourceRunsProvider } from "./run-now";
import { SourcesFilter } from "./sources-filter";
import { RankFileStatus } from "./rank-file-status";
import { PaidFinders, type PaidFindersData } from "./paid-finders";
import type { RankFileState } from "@/lib/rank-file";

const STATE_TONE: Record<SourceState, "good" | "neutral" | "warn" | "bad"> = { on: "good", off: "neutral", needs_key: "warn", error: "bad" };

const usd = (n: number) => `$${n.toFixed(2)}`;

/** The newest active key per provider (only its last four characters). */
function keysByProvider(secrets: AdminSecret[]): Map<string, AdminSecret> {
  const out = new Map<string, AdminSecret>();
  for (const s of secrets) if (s.active && !out.has(s.provider)) out.set(s.provider, s);
  return out;
}

function usageLine(s: DataSource, data: DataSourcesData): string | null {
  const parts: string[] = [];
  const runs = data.status.filter((r) => s.statusIds?.includes(r.source));
  const last = runs.map((r) => r.last_run_at).filter(Boolean).sort().at(-1);
  if (last) parts.push(`Last run ${when(last)}`);
  const requests = runs.reduce((n, r) => n + (r.requests_month ?? 0), 0);
  if (requests) parts.push(`${num(requests)} requests this month`);
  const searches = s.searchProvider ? data.searches.filter((x) => x.provider === s.searchProvider).reduce((n, x) => n + x.n, 0) : 0;
  if (searches) parts.push(`${num(searches)} paid searches this month`);
  const spend = s.spendProvider ? data.spend.find((x) => x.provider === s.spendProvider) : undefined;
  if (spend && s.spendProvider === "dataforseo") parts.push(`${usd(Number(spend.cost_usd))} spent this month (as DataForSEO reports it)`);
  if (spend && s.spendProvider !== "dataforseo") parts.push(`${num(Number(spend.credits))} credits used this month`);
  if (!last && s.statusIds?.length) parts.push("No run recorded yet");
  return parts.length ? parts.join(" · ") : null;
}

function KeySlot({ source, secret, canChange }: { source: DataSource; secret: AdminSecret | undefined; canChange: boolean }) {
  if (!source.key) return null;
  const masked = maskedKey(secret?.last4);
  return (
    <div className="flex flex-col gap-1">
      <p className="text-meta text-fg-2">
        Key: {masked ? <span className="font-mono text-fg">{masked}</span> : <span>not set</span>}
        {secret?.rotated_at || secret?.created_at ? <span> · set {when(secret.rotated_at ?? secret.created_at)}</span> : null}
      </p>
      {canChange ? (
        <Disclosure summary={masked ? "Replace the key" : "Add the key"} aria-label={`${masked ? "Replace" : "Add"} the key for ${source.name}`} summaryClassName="w-fit! rounded-chip px-1 text-meta font-normal text-fg-2 hover:bg-hover hover:text-fg">
          <ActionForm action={secret ? rotateSecret : addSecret} inline size="sm" variant="secondary" submit="Save key" submitLabel={`Save key for ${source.name}`} pending="Saving…" className="mt-2 justify-start">
            {secret ? <input type="hidden" name="id" value={secret.id} /> : null}
            <input type="hidden" name="provider" value={source.key.provider} />
            <input type="hidden" name="label" value="Data sources" />
            <input
              name="key"
              // The SEC contact is an app name and an email, not a secret: shown as typed.
              type={source.key.provider === "sec_user_agent" ? "text" : "password"}
              autoComplete="off"
              required
              placeholder={source.key.hint}
              aria-label={`${source.name} key`}
              className={`${inputClass} h-7 max-w-md flex-1 font-mono text-meta`}
            />
          </ActionForm>
          <p className="mt-1 text-meta text-fg-2">{source.key.hint} Sealed before it's stored; it can't be shown again.</p>
        </Disclosure>
      ) : null}
    </div>
  );
}

function SourceRow({ s, data, settings, keys, canChange, rankFile }: { s: DataSource; data: DataSourcesData; settings: Map<string, unknown>; keys: Map<string, AdminSecret>; canChange: boolean; rankFile: RankFileState }) {
  const switchOn = s.switchKey ? settings.get(s.switchKey) !== false : true;
  const secret = s.key ? keys.get(s.key.provider) : undefined;
  const state = sourceState(s, { switchOn, hasKey: Boolean(secret), status: data.status });
  const error = data.status.find((r) => s.statusIds?.includes(r.source) && r.last_error)?.last_error;
  const usage = usageLine(s, data);
  return (
    <li className="flex flex-col gap-2 px-4 py-4" data-filter-text={`${s.name} ${s.supplies} ${STATE_LABEL[state]} ${GROUP_TITLE[s.group]} ${s.key ? "key" : ""}`}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-72 flex-col gap-0.5">
          <p className="flex flex-wrap items-center gap-2 text-ui font-medium text-fg">
            {s.name} <Pill tone={STATE_TONE[state]}>{STATE_LABEL[state]}</Pill>
          </p>
          <p className="text-meta text-fg-2">{s.supplies}</p>
          {usage ? <p className="text-meta text-fg-2 tnum">{usage}</p> : null}
          {error ? <p className="text-meta text-red">Last error: {error}</p> : null}
        </div>
        {s.switchKey ? <BooleanSetting settingKey={s.switchKey} value={switchOn} label={`${s.name} on`} disabled={!canChange} /> : null}
      </div>
      {/* Link ranks: this Mac's copy and every team Mac's, downloaded on idle time (no button; the switch is all). */}
      {s.id === "common_crawl_ranks" ? <RankFileStatus initial={rankFile} /> : null}
      <KeySlot source={s} secret={secret} canChange={canChange} />
      {RUN_TASK[s.id] ? (
        <RunNow sourceId={s.id} name={s.name} canChange={canChange} blocked={runBlocked(s, { switchOn, hasKey: Boolean(secret), running: null })} />
      ) : null}
      <Disclosure summary="Cost, limits and terms" aria-label={`Cost, limits and terms for ${s.name}`} summaryClassName="w-fit! rounded-chip px-1 text-meta font-normal text-fg-2 hover:bg-hover hover:text-fg">
        <dl className="mt-2 grid gap-x-4 gap-y-1 text-meta text-fg-2 sm:grid-cols-[8rem_1fr]">
          <dt className="font-medium text-fg">Cost</dt>
          <dd>{s.cost}</dd>
          <dt className="font-medium text-fg">Rate limits</dt>
          <dd>{s.rateLimit}</dd>
          <dt className="font-medium text-fg">Terms</dt>
          <dd>
            {s.terms}
            {s.checked ? ` Checked ${s.checked}.` : ""}
          </dd>
        </dl>
      </Disclosure>
    </li>
  );
}

export function SourcesView({ data, settingsRows, secrets, canChange, runs, rankFile, paidFinders = null }: { data: DataSourcesData; settingsRows: PlatformSetting[]; secrets: AdminSecret[]; canChange: boolean; runs: SourceRun[]; rankFile: RankFileState; paidFinders?: PaidFindersData | null }) {
  const settings = new Map(settingsRows.map((s) => [s.key, s.value]));
  const keys = keysByProvider(secrets);
  const groups: SourceGroup[] = ["paid", "intel", "free"];
  const capOf = (key: string, fallback: number) => (typeof settings.get(key) === "number" ? (settings.get(key) as number) : fallback);
  return (
    <SourceRunsProvider initial={runs}>
      <SourcesFilter nav={[...groups.map((g) => ({ id: `sources-${g}`, label: GROUP_TITLE[g] })), { id: "sources-caps", label: "Monthly caps" }, { id: "sources-mentions", label: "Daily search caps" }]}>
        {groups.map((g) => (
          <div key={g} id={`sources-${g}`} data-filter-section className="scroll-mt-[calc(var(--sticky-top)+7.5rem)]">
            <Section title={GROUP_TITLE[g]} card flush>
              <ul className="flex flex-col divide-y divide-line">
                {DATA_SOURCES.filter((s) => s.group === g).map((s) => (
                  <SourceRow key={s.id} s={s} data={data} settings={settings} keys={keys} canChange={canChange} rankFile={rankFile} />
                ))}
              </ul>
            </Section>
          </div>
        ))}

        <div id="sources-caps" data-filter-section className="scroll-mt-[calc(var(--sticky-top)+7.5rem)]">
        <Section title="Monthly caps" description="Paid lookups and cloud AI stop for the month once a cap is reached." card flush>
          <ul className="flex flex-col divide-y divide-line">
            <PaidFinders data={paidFinders} canChange={canChange} />
            <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-4" data-filter-text="DataForSEO monthly cap dollars spend budget paid">
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-ui font-medium">DataForSEO, dollars a month</span>
                <span className="text-meta text-fg-2 tnum">{usd(Number(data.spend.find((x) => x.provider === "dataforseo")?.cost_usd ?? 0))} spent this month, as DataForSEO reports each call.</span>
              </span>
              <NumberSetting settingKey="dataforseo_monthly_cap_usd" value={capOf("dataforseo_monthly_cap_usd", 10)} label="DataForSEO monthly cap in dollars" max={10_000} disabled={!canChange} />
            </li>
            <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-4" data-filter-text="Company lookups website visitors reveal monthly cap dollars spend budget paid">
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-ui font-medium">Company lookups for website visits, dollars a month</span>
                <span className="text-meta text-fg-2">Only for sites with paid lookups on, after the free ones. Spend shows in Admin › Websites.</span>
              </span>
              <NumberSetting settingKey="ip_reveal_monthly_cap_usd" value={capOf("ip_reveal_monthly_cap_usd", 5)} label="Company lookups for website visits monthly cap in dollars" max={10_000} disabled={!canChange} />
            </li>
            {CREDIT_CAPS.map((c) => (
              <li key={c.key} className="flex flex-wrap items-center justify-between gap-3 px-4 py-4" data-filter-text={`${c.name} monthly cap credits budget paid`}>
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-ui font-medium">{c.name}, credits a month</span>
                  <span className="text-meta text-fg-2 tnum">{num(Number(data.spend.find((x) => x.provider === c.provider)?.credits ?? 0))} credits used this month. {c.free}</span>
                </span>
                <NumberSetting settingKey={c.key} value={capOf(c.key, c.fallback)} label={`${c.name} monthly cap in credits`} max={100_000} disabled={!canChange} />
              </li>
            ))}
            {AI_SPEND_CAPS.map((c) => (
              <li key={c.key} className="flex flex-wrap items-center justify-between gap-3 px-4 py-4" data-filter-text={`${c.name} cloud ai monthly daily cap dollars spend budget limit`}>
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-ui font-medium">{c.name}</span>
                  <span className="text-meta text-fg-2">{c.note}</span>
                </span>
                <NumberSetting settingKey={c.key} value={capOf(c.key, c.fallback)} label={c.name} max={100_000} disabled={!canChange} />
              </li>
            ))}
          </ul>
        </Section>
        </div>

        <div id="sources-mentions" data-filter-section className="scroll-mt-[calc(var(--sticky-top)+7.5rem)]">
        <Section title="Reddit and LinkedIn searches a day" description="Each workspace's daily cap for mention searches, inside its monthly search cap." card flush>
          <ul className="flex flex-col divide-y divide-line">
            {data.mention_caps.map((w) => (
              <li key={w.workspace_id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3" data-filter-text={`${w.name} reddit linkedin mentions searches daily cap serper`}>
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-ui font-medium">{w.name}</span>
                  <span className="text-meta text-fg-2 tnum">{num(w.used_today)} used today</span>
                </span>
                <MentionCapInput workspaceId={w.workspace_id} name={w.name} initial={w.cap} disabled={!canChange} />
              </li>
            ))}
            {data.mention_caps.length === 0 ? (
              <li className="px-4 py-3 text-meta text-fg-2" data-filter-text="reddit linkedin mentions searches daily cap no workspaces">
                No workspaces yet.
              </li>
            ) : null}
          </ul>
        </Section>
        </div>
      </SourcesFilter>
    </SourceRunsProvider>
  );
}
