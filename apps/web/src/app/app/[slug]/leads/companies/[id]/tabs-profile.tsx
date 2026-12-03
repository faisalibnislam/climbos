// The company page's profile tabs: Company data, Contacts, Technologies,
// Financials and Digital presence. Each loads only what it shows.

import type { CompanyFacts } from "@climbos/leads";
import { describeRank, type RankRow } from "@climbos/seo/vitals";
import Link from "next/link";
import { Suspense } from "react";
import { displayAddress } from "@/lib/address-case";
import { DetailsList, Pill, Section, Tooltip } from "@/components/ui";
import { CopyValue, EmailText } from "@/components/ui/copy-value";
import { companyMatches, type CompanyMatches } from "@/lib/directory";
import { formatDate } from "@/lib/format";
import { NOT_AVAILABLE } from "@/lib/intel";
import { TECH_GAPS, TECH_GAP_GROUP, TECH_GAP_LABEL } from "@climbos/leads/intel";
import { mustRows } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { DirectoryResults } from "../../directory/directory-results";
import { ScrollToHash } from "../../../scroll-to-hash";
import { CONSENT_LABEL, emailBadge } from "../score-tone";
import { AddPersonButton } from "./company-actions";
import { CompanyNoteForm } from "./company-forms";
import { PHONE_TYPE, SIGNAL_COLUMNS, searchedLinkedIn, sourceLabel, tabHref, type Enrichment, type TabProps, type TechItem } from "./company-shared";
import { FactsCard } from "./signal-cards";
import { ProfileCard } from "./profile-card";
import { ProfileRefreshButton } from "./profile-refresh";
import { SignalList, topicNames, type SignalRow } from "./signal-list";

type EmailCheck = { source?: string; confidence?: number; catch_all?: boolean | null } | null;

function NotAvailable({ what }: { what?: string }) {
  return <p className="text-meta text-fg-2">{what ? `${what}: ` : ""}{NOT_AVAILABLE}</p>;
}

/** The website line, with Common Crawl's archived copy when the site couldn't be read. */
function WebsiteValue({ c, enrichment }: { c: TabProps["c"]; enrichment: Enrichment }) {
  if (!c.website) return null;
  const archived = enrichment.website?.source === "commoncrawl" ? enrichment.website : null;
  return (
    <span className="flex min-w-0 flex-col">
      {/* Copy and ↗ (opens the site in the browser), as everywhere a website shows. */}
      <CopyValue value={c.website} label="website" open={c.website}>
        <span className="truncate">{String(c.website).replace(/^https?:\/\//, "")}</span>
      </CopyValue>
      {archived ? (
        <span className="text-meta text-fg-2">
          Read from Common Crawl&apos;s copy{archived.captured_at ? ` of ${new Date(archived.captured_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}` : ""}: the site {archived.reason === "blocked" ? "turned our reader away" : "didn't answer"}
        </span>
      ) : enrichment.website ? (
        <span className="text-meta text-fg-2">From {sourceLabel(enrichment.website.source).toLowerCase()}</span>
      ) : null}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Company data
// ---------------------------------------------------------------------------

export function CompanyDataTab({ slug, c, canEdit, base }: TabProps) {
  const enrichment = (c.enrichment ?? {}) as Enrichment;
  const from = (key: string) => (enrichment[key] ? <span className="text-meta text-fg-2">From {sourceLabel(enrichment[key].source).toLowerCase()}</span> : null);
  const phoneInfo = enrichment.phone?.display && enrichment.phone.phone_type ? PHONE_TYPE[enrichment.phone.phone_type] : null;
  return (
    <div className="grid gap-section lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="flex min-w-0 flex-col gap-section">
        <Section
          title="Company profile"
          description="What their website says they sell, to whom, and where. Each value cites its page."
          card
          actions={canEdit && c.website ? <ProfileRefreshButton slug={slug} companyId={c.id} label={c.profile ? "Refresh profile" : "Read profile"} /> : null}
        >
          <ProfileCard profile={c.profile} />
        </Section>
        <Section title="Details" card>
          <DetailsList
            items={[
              { label: "Website", value: <WebsiteValue c={c} enrichment={enrichment} /> },
              { label: "Email", value: c.email ? <span className="flex min-w-0 flex-col"><span className="truncate">{c.email}</span>{from("email")}</span> : null },
              {
                label: "Phone",
                value: c.phone ? (
                  <span className="flex flex-col">
                    <span>{enrichment.phone?.display ?? c.phone}</span>
                    {from("phone")}
                    {phoneInfo ? <span className="text-meta text-fg-2">{phoneInfo}</span> : null}
                  </span>
                ) : null,
              },
              { label: "Address", value: (c.address ?? c.city) ? <span className="flex flex-col"><span>{displayAddress(c.address ?? c.city)}</span>{from("address")}</span> : null },
              { label: "Country", value: c.country ?? null },
              { label: "Category", value: c.category ? <span className="flex flex-col"><span>{c.category}</span>{from("category")}</span> : null },
              { label: "Notes", value: c.notes ? <span className="whitespace-pre-wrap break-words">{c.notes}</span> : null },
            ]}
          />
        </Section>
        {canEdit ? (
          <Section
            title="Add a note"
            card
            flush
            actions={
              <Link href={tabHref(base, c.id, "history")} className="text-meta text-fg-2 hover:text-fg hover:underline">
                All activity
              </Link>
            }
          >
            <CompanyNoteForm slug={slug} companyId={c.id} />
          </Section>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-col gap-section">
        <FactsCard facts={(c.facts as CompanyFacts | null) ?? {}} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Contacts
// ---------------------------------------------------------------------------

export async function ContactsTab({ slug, workspaceId, c, canEdit, base }: TabProps) {
  const supabase = await createClient();
  const matches = c.domain ? companyMatches(workspaceId, c.id) : Promise.resolve(null);
  const people = mustRows(
    await supabase
      .from("contacts")
      .select("id, full_name, role, seniority, email, phone, email_status, email_check, linkedin_url, consent, consent_source, source, enrichment")
      .eq("company_id", c.id)
      .eq("workspace_id", workspaceId)
      .order("created_at"),
    "the company's people",
  );
  const pattern = c.email_pattern as { pattern: string; confidence: number } | null;
  const noConsent = people.filter((p) => p.consent === "none").length;
  return (
    <div className="flex min-w-0 flex-col gap-section">
      <Section
        card
        flush
        title={
          <>
            People <span className="tnum font-normal text-fg-2">{people.length}</span>
          </>
        }
        description={pattern ? `Emails look like ${pattern.pattern}@${c.domain} (${Math.round(pattern.confidence * 100)}% sure)` : undefined}
        actions={canEdit ? <AddPersonButton slug={slug} companyId={c.id} companyName={c.name} /> : null}
      >
        {noConsent ? (
          <p className="mx-4 rounded-chip bg-amber-soft px-3 py-2 text-meta text-amber">
            {noConsent === people.length ? "None of these people have" : `${noConsent} of these people haven't`} agreed to hear from you. They can&apos;t join email journeys, and outreach to them needs an approved campaign.
          </p>
        ) : null}
        {people.length ? (
          <ul>
            {people.map((p) => {
              const check = p.email_check as EmailCheck;
              const badge = p.email ? emailBadge(p.email_status, p.email_check) : null;
              const src = (p.enrichment as Record<string, { source?: string }> | null)?.email?.source ?? check?.source ?? null;
              const likely = searchedLinkedIn(p.enrichment);
              return (
                <li key={p.id} id={`contact-${p.id}`} className="flex scroll-mt-20 flex-wrap items-center gap-3 border-t border-line px-4 py-3 outline-none target:bg-sage-soft">
                  <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-full bg-sage-soft text-meta font-semibold text-sage">
                    {(p.full_name ?? p.email ?? "?").slice(0, 1).toUpperCase()}
                  </span>
                  <div className="min-w-0 flex-1 basis-48">
                    <p className="flex min-w-0 items-center gap-1.5 text-ui font-medium">
                      <Link href={`${base}/contacts/${p.id}`} className="truncate hover:underline">
                        {p.full_name ?? "Unnamed"}
                      </Link>
                      {p.linkedin_url ? (
                        <Tooltip content={likely ? "Found by web search: likely this person. Check before you rely on it." : null}>
                          <CopyValue value={p.linkedin_url} label={`LinkedIn address for ${p.full_name ?? "this person"}`} open={p.linkedin_url}>
                            <a href={p.linkedin_url} target="_blank" rel="noreferrer" className="shrink-0 text-meta font-normal text-sage hover:underline">
                              {likely ? "LinkedIn (likely)" : "LinkedIn"}
                            </a>
                          </CopyValue>
                        </Tooltip>
                      ) : null}
                    </p>
                    <p className="truncate text-meta text-fg-2">{[p.role ?? "Role unknown", p.seniority].filter(Boolean).join(", ")}</p>
                  </div>
                  <div className="flex min-w-0 flex-col items-start gap-0.5 sm:items-end">
                    <div className="flex min-w-0 items-center gap-1.5">
                      {p.email ? (
                        <CopyValue value={p.email} label={`email for ${p.full_name ?? "this person"}`}>
                          <EmailText email={p.email} className="text-ui" />
                        </CopyValue>
                      ) : (
                        <span className="text-ui text-fg-2">No email yet</span>
                      )}
                      {badge ? (
                        <Tooltip content={badge.title}>
                          <span className="shrink-0">
                            <Pill tone={badge.tone}>{badge.label}</Pill>
                          </span>
                        </Tooltip>
                      ) : null}
                    </div>
                    {p.phone ? (
                      <CopyValue value={p.phone} label={`phone for ${p.full_name ?? "this person"}`}>
                        <span className="tnum min-w-0 text-ui">{p.phone}</span>
                      </CopyValue>
                    ) : null}
                    <p className="text-meta text-fg-2">
                      {src ? `${sourceLabel(src)}${check?.confidence !== undefined ? `, ${Math.round(check.confidence * 100)}% sure` : ""}${check?.catch_all ? ", accepts any address" : ""}` : null}
                      {src ? " · " : null}
                      <Tooltip content={p.consent_source ?? null}>
                        <span className={p.consent === "none" ? "text-amber" : "text-sage"}>{CONSENT_LABEL[p.consent] ?? p.consent}</span>
                      </Tooltip>
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="border-t border-line px-4 py-3 text-ui text-fg-2">
            {c.website ? "No people yet. Find them on the company's own website, or add someone you know." : "No people yet. Add someone you know."}
          </p>
        )}
      </Section>
      <ScrollToHash />
      {c.domain ? (
        <Suspense fallback={null}>
          <DirectoryMatches slug={slug} matches={matches} canEdit={canEdit} />
        </Suspense>
      ) : null}
    </div>
  );
}

/** People at this company's domain in the climbOS Directory (none when it is turned off). */
async function DirectoryMatches({ slug, matches, canEdit }: { slug: string; matches: Promise<CompanyMatches | null>; canEdit: boolean }) {
  const m = await matches;
  if (!m?.total || !m.domain) return null;
  return (
    <Section
      card
      flush
      title={`${m.total.toLocaleString("en-GB")} ${m.total === 1 ? "person" : "people"} here in the climbOS Directory`}
      actions={
        <Link href={`/app/${slug}/leads/directory?company=${encodeURIComponent(m.domain)}`} className="text-meta text-fg-2 hover:text-fg hover:underline">
          See all
        </Link>
      }
    >
      <div className="border-t border-line">
        {m.people.length ? <DirectoryResults slug={slug} people={m.people} canAdd={canEdit} showCompany={false} /> : <p className="px-4 py-3 text-ui text-fg-2">They are all in your leads already.</p>}
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Technologies
// ---------------------------------------------------------------------------

async function signalsOfKinds(workspaceId: string, companyId: string, kinds: string[], limit = 50) {
  const supabase = await createClient();
  const rows = mustRows(
    await supabase.from("company_signals").select(SIGNAL_COLUMNS).eq("company_id", companyId).eq("workspace_id", workspaceId).in("kind", kinds).order("detected_at", { ascending: false }).limit(limit),
    "the company's signals",
  ) as unknown as SignalRow[];
  return { rows, topics: await topicNames(supabase, rows.map((r) => r.topic_id)) };
}

function ToolGroup({ title, tools }: { title: string; tools: TechItem[] }) {
  if (!tools.length) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-meta text-fg-2">{title}</span>
      <div className="flex flex-wrap gap-1.5">
        {tools.map((t) => (
          <Pill key={t.name}>{t.name}</Pill>
        ))}
      </div>
    </div>
  );
}

/** A technology in the history (public.company_tools): first and last detected, status, and what the detection rests on. */
type ToolRow = {
  name: string;
  grp: string;
  category: string | null;
  vendor: string | null;
  status: "active" | "unconfirmed" | "removed";
  first_seen: string;
  last_seen: string;
  removed_at: string | null;
  detected_by: string;
  evidence: string | null;
  evidence_url: string | null;
  confidence: number | null;
  version: string | null;
  version_status: "current" | "outdated" | "eol" | null;
  version_evidence: string | null;
  version_confidence: number | null;
};

const VERSION_PILL: Record<"current" | "outdated" | "eol", { label: string; tone: "good" | "warn" | "bad" }> = {
  current: { label: "Current", tone: "good" },
  outdated: { label: "Outdated", tone: "warn" },
  eol: { label: "End of life", tone: "bad" },
};

/** A version with what it rests on; its status only when the reading is sure enough to act on. */
function VersionBadge({ t }: { t: ToolRow }) {
  if (!t.version) return null;
  const sure = (t.version_confidence ?? 0) >= 0.6;
  const pill = t.version_status && sure ? VERSION_PILL[t.version_status] : null;
  const why = [t.version_evidence ? `Read from ${t.version_evidence}` : null, t.version_confidence !== null ? `confidence ${Math.round(t.version_confidence * 100)}%` : null].filter(Boolean).join(", ");
  return (
    <Tooltip content={why || "Version read on their site"}>
      <span className="inline-flex items-center gap-1.5">
        <span className="tnum text-meta text-fg-2">{t.version}</span>
        {pill ? <Pill tone={pill.tone}>{pill.label}</Pill> : null}
      </span>
    </Tooltip>
  );
}

const DETECTED_BY: Record<string, string> = { website: "On their website", webappanalyzer: "On their website", dns: "From their DNS records", github: "On their GitHub" };

function ToolHistory({ tools }: { tools: ToolRow[] }) {
  return (
    <ul className="flex flex-col divide-y divide-line">
      {tools.map((t) => (
        <li key={t.name} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-2">
          <span className="flex min-w-0 flex-col">
            <span className="flex items-center gap-1.5">
              {t.evidence ? (
                <Tooltip content={`${t.evidence}${t.confidence !== null ? ` (confidence ${Math.round(t.confidence * 100)}%)` : ""}`}>
                  <span>{t.name}</span>
                </Tooltip>
              ) : (
                <span>{t.name}</span>
              )}
              <VersionBadge t={t} />
              {t.status === "unconfirmed" ? <Pill>Not seen on the last check</Pill> : null}
            </span>
            <span className="text-meta text-fg-2">{[t.category, t.vendor && t.vendor !== t.name ? `by ${t.vendor}` : null].filter(Boolean).join(" · ")}</span>
          </span>
          <span className="tnum text-meta text-fg-2">
            {t.status === "removed" ? `${formatDate(t.first_seen)} – ${formatDate(t.removed_at)}` : `Since ${formatDate(t.first_seen)}, last seen ${formatDate(t.last_seen)}`}
            {t.evidence_url ? (
              <>
                {" · "}
                <CopyValue value={t.evidence_url} label="evidence link" open={t.evidence_url}>
                  <a href={t.evidence_url} target="_blank" rel="noreferrer" className="underline-offset-2 hover:underline">
                    Evidence
                  </a>
                </CopyValue>
              </>
            ) : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

export async function TechnologiesTab({ slug, workspaceId, c, canEdit }: TabProps) {
  const supabase = await createClient();
  const [history, changes] = await Promise.all([
    supabase
      .from("company_tools")
      .select("name, grp, category, vendor, status, first_seen, last_seen, removed_at, detected_by, evidence, evidence_url, confidence, version, version_status, version_evidence, version_confidence")
      .eq("company_id", c.id)
      .eq("workspace_id", workspaceId)
      .order("last_seen", { ascending: false })
      .limit(300),
    signalsOfKinds(workspaceId, c.id, ["tool_change", "competitor"]),
  ]);
  const tools = mustRows(history, "the company's technology history") as ToolRow[];
  const current = tools.filter((t) => t.status !== "removed");
  const removed = tools.filter((t) => t.status === "removed");
  const groups = ["On their website", "From their DNS records", "On their GitHub"].map((title) => ({ title, tools: current.filter((t) => (DETECTED_BY[t.detected_by] ?? "On their website") === title).sort((a, b) => a.name.localeCompare(b.name)) }));
  // Before the first history was written, the company's stored list is all there is.
  const all = ((c.tech as TechItem[] | null) ?? []).filter((t) => t && typeof t.name === "string");
  return (
    <div className="grid gap-section lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="flex flex-col gap-section">
        <Section title="Tools they use" description="Detected on their website, in their DNS records and on their GitHub, with when each was first and last seen." card>
          {current.length ? (
            <div className="flex flex-col gap-4">
              {groups
                .filter((g) => g.tools.length)
                .map((g) => (
                  <div key={g.title} className="flex flex-col gap-1">
                    <span className="text-meta text-fg-2">{g.title}</span>
                    <ToolHistory tools={g.tools} />
                  </div>
                ))}
            </div>
          ) : all.length ? (
            <div className="flex flex-col gap-3">
              <ToolGroup title="On their website" tools={all.filter((t) => t.source !== "dns" && t.source !== "github")} />
              <ToolGroup title="From their DNS records" tools={all.filter((t) => t.source === "dns")} />
              <ToolGroup title="Languages on their GitHub" tools={all.filter((t) => t.source === "github")} />
            </div>
          ) : (
            <NotAvailable what="Tools" />
          )}
        </Section>
        <TechGapsSection c={c} />
        {removed.length ? (
          <Section title="Tools they stopped using" description="Gone from two checks in a row." card>
            <ToolHistory tools={removed} />
          </Section>
        ) : null}
      </div>
      <Section title="Tool changes" description="Tools they started, stopped or replaced, and your competitors on their site, newest first." card flush>
        <SignalList slug={slug} signals={changes.rows} topics={changes.topics} canEdit={canEdit} empty={`Tool changes: ${NOT_AVAILABLE}`} />
      </Section>
    </div>
  );
}

/** What their site doesn't show (no analytics, no CRM…), only when climbOS has read it: unread is not missing. */
function TechGapsSection({ c }: { c: TabProps["c"] }) {
  const readAt = typeof c.tech_read_at === "string" ? c.tech_read_at : null;
  const groups: string[] = Array.isArray(c.tech_groups) ? c.tech_groups : [];
  const gaps = TECH_GAPS.filter((g) => !groups.includes(TECH_GAP_GROUP[g]));
  const pages = typeof c.tech_pages === "number" ? c.tech_pages : null;
  return (
    <Section
      title="Not on their site"
      description={readAt ? `climbOS read the site on ${formatDate(readAt)}${pages ? ` (${pages} page${pages === 1 ? "" : "s"})` : ""} and found none of these.` : "Not known until climbOS reads their site."}
      card
    >
      {readAt ? (
        gaps.length ? (
          <ul className="flex flex-wrap gap-1.5">
            {gaps.map((g) => (
              <li key={g}>
                <Pill>{TECH_GAP_LABEL[g]}</Pill>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-meta text-fg-2">Their site shows a tool in every category climbOS looks for.</p>
        )
      ) : (
        <NotAvailable what="Missing categories" />
      )}
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Financials
// ---------------------------------------------------------------------------

type FigureRow = { source: string; metric: string; period_start: string | null; period_end: string; value: number; currency: string; form: string | null; filed: string | null; source_url: string };

const METRIC_LABEL: Record<string, string> = {
  revenue: "Revenue",
  net_income: "Net income (profit or loss)",
  total_assets: "Total assets",
  net_assets: "Net assets",
  total_assets_less_current_liabilities: "Total assets less current liabilities",
  current_assets: "Current assets",
  cash: "Cash at bank",
};
const METRIC_ORDER = Object.keys(METRIC_LABEL);

function money(value: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en-GB", { style: "currency", currency, notation: Math.abs(value) >= 1e6 ? "compact" : "standard", maximumFractionDigits: Math.abs(value) >= 1e6 ? 1 : 0 }).format(value);
  } catch {
    return `${currency} ${value.toLocaleString("en-GB")}`;
  }
}

export async function FinancialsTab({ slug, workspaceId, c, canEdit }: TabProps) {
  const supabase = await createClient();
  const [moneySignals, figuresRes] = await Promise.all([
    signalsOfKinds(workspaceId, c.id, ["funding", "budget", "tender", "financials"]),
    supabase
      .from("company_financials")
      .select("source, metric, period_start, period_end, value, currency, form, filed, source_url")
      .eq("company_id", c.id)
      .eq("workspace_id", workspaceId)
      .order("period_end", { ascending: false })
      .limit(100),
  ]);
  const figures = mustRows(figuresRes, "the company's reported figures") as FigureRow[];
  const facts = (c.facts as CompanyFacts | null) ?? {};
  // The latest period of each metric, with the one before it.
  const latest = METRIC_ORDER.map((m) => ({ metric: m, rows: figures.filter((f) => f.metric === m).slice(0, 2) })).filter((x) => x.rows.length);
  const row = (f: FigureRow, prev: FigureRow | undefined) => (
    <span className="flex flex-col">
      <span className="tnum">
        {money(Number(f.value), f.currency)}
        {prev && prev.currency === f.currency ? <span className="text-meta text-fg-2"> (was {money(Number(prev.value), prev.currency)})</span> : null}
      </span>
      <span className="text-meta text-fg-2">
        {f.period_start ? `Year to ${formatDate(f.period_end)}` : `At ${formatDate(f.period_end)}`} ·{" "}
        <CopyValue value={f.source_url} label="source link" open={f.source_url}>
          <a href={f.source_url} target="_blank" rel="noreferrer" className="underline-offset-2 hover:underline">
          {sourceLabel(f.source)}
          {f.form ? `, ${f.form}` : ""}
        </a>
        </CopyValue>
        {f.filed ? `, filed ${formatDate(f.filed)}` : ""}
      </span>
    </span>
  );
  return (
    <div className="grid gap-section lg:grid-cols-[minmax(0,1fr)_360px]">
      <Section title="Funding, contracts, tenders and accounts" description="Filings, rounds, public awards, tenders they published and changes in their reported figures, each with its source." card flush>
        <SignalList slug={slug} signals={moneySignals.rows} topics={moneySignals.topics} canEdit={canEdit} empty={`Funding, contracts and grants: ${NOT_AVAILABLE}`} />
      </Section>
      <Section title="Reported figures" card>
        <DetailsList
          items={[
            ...(latest.length
              ? latest.map((x) => ({ label: METRIC_LABEL[x.metric] ?? x.metric, value: row(x.rows[0]!, x.rows[1]) }))
              : [
                  { label: "Revenue", value: <span className="text-fg-2">{NOT_AVAILABLE}</span> },
                  { label: "Accounts", value: <span className="text-fg-2">{NOT_AVAILABLE}</span> },
                ]),
            {
              label: "Employees",
              value: facts.employees ? (
                <span className="flex flex-col">
                  <span>{facts.employees.value}</span>
                  <span className="text-meta text-fg-2">From {sourceLabel(facts.employees.source).toLowerCase()}</span>
                </span>
              ) : (
                <span className="text-fg-2">{NOT_AVAILABLE}</span>
              ),
            },
          ]}
        />
        <p className="text-meta text-fg-2">Figures as the company filed them (SEC EDGAR, Companies House accounts), never estimated.</p>
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Digital presence
// ---------------------------------------------------------------------------

type MetricRow = { source: string; day: string; data: Record<string, unknown> | null };

const METRIC_SOURCE: Record<string, string> = { commoncrawl: "Common Crawl link rank", crux: "Chrome UX Report", pagespeed: "PageSpeed Insights" };

type EstimateRow = { metric: string; value: number | null; detail: Record<string, unknown>; observed_at: string };
const EST_LABEL: Record<string, string> = {
  organic_traffic: "Organic visits a month",
  paid_traffic: "Paid visits a month",
  organic_keywords: "Keywords they rank for",
  paid_keywords: "Keywords they advertise on",
  backlinks: "Backlinks",
  referring_domains: "Sites linking to them",
  domain_rank: "Domain rank (0-100)",
};
const est = (n: number | null) => (n === null ? NOT_AVAILABLE : Math.round(n).toLocaleString("en-GB"));

export async function DigitalTab({ workspaceId, c }: TabProps) {
  const supabase = await createClient();
  // DataForSEO's estimates (intelligence step 5): always labelled estimated, never the company's own figures.
  const estimates = mustRows(
    await supabase.from("company_digital_estimates").select("metric, value, detail, observed_at").eq("company_id", c.id).eq("workspace_id", workspaceId),
    "the estimates",
  ) as unknown as EstimateRow[];
  const byMetric = new Map(estimates.map((e) => [e.metric, e]));
  const topKeywords = ((byMetric.get("top_keywords")?.detail?.keywords as { keyword: string; volume: number | null; position: number | null; url: string | null }[] | undefined) ?? []).slice(0, 10);
  const estimatedAt = estimates.map((e) => e.observed_at).sort().at(-1);
  const metrics = c.domain
    ? (mustRows(
        await supabase.from("site_metrics").select("source, day, data").eq("workspace_id", workspaceId).eq("domain", c.domain).order("day", { ascending: false }).limit(20),
        "the site's readings",
      ) as unknown as MetricRow[])
    : [];
  const latest = new Map<string, MetricRow>();
  for (const m of metrics) if (!latest.has(m.source)) latest.set(m.source, m);
  const rank = latest.get("commoncrawl")?.data as RankRow | undefined;
  const socials = ((c.socials as { network: string; url: string }[] | null) ?? []).filter((s) => s && /^https?:\/\//i.test(s.url));
  const enrichment = (c.enrichment ?? {}) as Enrichment;
  return (
    <div className="grid gap-section lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <Section title="Website" card>
        <DetailsList
          items={[
            { label: "Website", value: c.website ? <WebsiteValue c={c} enrichment={enrichment} /> : <span className="text-fg-2">{NOT_AVAILABLE}</span> },
            {
              label: "Link rank",
              value: rank?.rank ? (
                <Tooltip content={`Harmonic centrality rank in Common Crawl's web graph (${rank.release}): how well linked the site is by other well-linked sites.`}>
                  <span className="flex flex-col">
                    <span className="tnum">{describeRank(rank.rank)}</span>
                    <span className="text-meta text-fg-2">From Common Crawl</span>
                  </span>
                </Tooltip>
              ) : rank ? (
                <span className="text-meta text-fg-2">Not in Common Crawl&apos;s web graph yet</span>
              ) : (
                <span className="text-fg-2">{NOT_AVAILABLE}</span>
              ),
            },
            ...[...latest.values()]
              .filter((m) => m.source !== "commoncrawl")
              .map((m) => ({ label: METRIC_SOURCE[m.source] ?? m.source, value: <span className="text-meta text-fg-2">Read {formatDate(m.day)}</span> })),
            ...(estimates.length ? [] : [{ label: "Traffic and keywords", value: <span className="text-fg-2">{NOT_AVAILABLE}</span> }]),
          ]}
        />
      </Section>
      {estimates.length ? (
        <Section title="Traffic, keywords and links" description={`Estimated by DataForSEO${estimatedAt ? `, ${formatDate(estimatedAt)}` : ""}; not the company's own figures.`} card>
          <DetailsList
            items={Object.keys(EST_LABEL)
              .filter((k) => byMetric.has(k))
              .map((k) => ({
                label: EST_LABEL[k]!,
                value: (
                  <span className="flex items-center gap-2">
                    <span className="tnum">{est(byMetric.get(k)!.value)}</span>
                    <Pill>Estimated</Pill>
                  </span>
                ),
              }))}
          />
          {topKeywords.length ? (
            <div className="mt-3 flex flex-col gap-1">
              <p className="text-meta font-medium text-fg-2">Top keywords (estimated)</p>
              <ul className="flex flex-col">
                {topKeywords.map((k) => (
                  <li key={k.keyword} className="flex items-baseline justify-between gap-3 text-ui">
                    <span className="min-w-0 truncate">{k.keyword}</span>
                    <span className="shrink-0 text-meta text-fg-2 tnum">
                      {k.position ? `#${k.position}` : ""}
                      {k.volume !== null ? ` · ${k.volume.toLocaleString("en-GB")} searches a month` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </Section>
      ) : null}
      <Section title="Profiles linked from their website" card>
        {socials.length ? (
          <ul className="-mx-1 flex flex-col">
            {socials.map((s) => (
              <li key={s.url}>
                {/* The profile's address with Copy and ↗ (opens it in the browser). */}
                <span className="flex h-8 items-center px-1 text-ui">
                  <CopyValue value={s.url} label={`${s.network} address`} open={s.url}>
                    <span className="capitalize">{s.network}</span>
                  </CopyValue>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <NotAvailable what="Profiles" />
        )}
      </Section>
    </div>
  );
}
