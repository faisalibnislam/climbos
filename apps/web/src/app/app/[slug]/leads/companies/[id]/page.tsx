import type { Metadata } from "next";
import type { CompanyFacts, HiringSummary } from "@climbos/leads";
import { describeRank, type RankRow } from "@climbos/seo/vitals";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { EnrichButton } from "../enrich-button";
import { Banner, DetailsList, PageBody, PageHeader, Pill, Section, Tooltip } from "@/components/ui";
import { IconArrowUpRight } from "@/components/icons";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { formatDateTime } from "@/lib/format";
import { companyMatches, type CompanyMatches } from "@/lib/directory";
import { must, mustRows } from "@/lib/must";
import { DirectoryResults } from "../../directory/directory-results";
import { PageSkeleton } from "../../../page-header";
import { ScrollToHash } from "../../../scroll-to-hash";
import { CONSENT_LABEL, emailBadge, scoreTone } from "../score-tone";
import { currencySymbol, workspaceCurrency } from "../../currency";
import { FactsCard } from "./signal-cards";
import { EVIDENCE_COLUMNS, EvidencePanel, type EvidenceSignal } from "../../intent/evidence-panel";
import { IntentBadge } from "../../intent/intent-badge";
import { CompanyNoteForm, type CompanyValues } from "./company-forms";
import { AddPersonButton, CompanyActions, CompanyLists } from "./company-actions";

export const metadata: Metadata = { title: "Company" };
export const maxDuration = 60;

export default function CompanyPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} rows={4} />}>
      <CompanyContent params={params} />
    </Suspense>
  );
}

const when = (iso: string) => formatDateTime(iso);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SOURCE_LABEL: Record<string, string> = {
  website: "Their website",
  pattern: "Email pattern",
  checks: "Free checks",
  reacher: "Mailbox check",
  bettercontact: "Paid lookup",
  web_search: "LinkedIn search",
  hiring: "Job board",
  wikidata: "Wikidata",
  companies_house: "Companies House",
  sec_edgar: "SEC EDGAR",
  gleif: "GLEIF",
  registries: "Open registries",
  csv: "CSV import",
  directory: "climbOS Directory",
  openstreetmap: "Public map data",
  manual: "Added by hand",
  phones: "Phone check",
  dns: "DNS records",
  feeds: "Blog and press feeds",
  wayback: "Wayback Machine",
  crtsh: "Certificate logs",
  gov_contracts: "Government contracts",
  github: "GitHub",
  hackernews: "Hacker News",
  commoncrawl: "Common Crawl's archived copy",
};
const PHONE_TYPE: Record<string, string> = { mobile: "Mobile", fixed_line: "Landline", fixed_line_or_mobile: "Landline or mobile", toll_free: "Toll-free", voip: "Internet phone" };
const sourceLabel = (s: string) => SOURCE_LABEL[s] ?? s;
const TRIGGER_LABEL: Record<string, string> = { manual: "By hand", bulk: "Several at once", import: "After an import", auto: "Automatic" };

type Reason = { factor: string; points: number; max: number; text: string };
type LogRow = { id: number; contact_id: string | null; source: string; ok: boolean; fields: string[]; confidence: number | null; cost_credits: number; paid: boolean; note: string | null; error: string | null };
type RunRow = { id: string; trigger: string; status: string; cost_credits: number; summary: unknown; error: string | null; started_at: string; enrichment_log: LogRow[] };
type EmailCheck = { source?: string; confidence?: number; catch_all?: boolean | null } | null;

const COMPANY_COLUMNS =
  "id, name, domain, website, email, phone, address, city, country, category, notes, tech, socials, enrichment, score_reasons, email_pattern, fit_score, intent_score, intent_reasons, intent_need, hiring, facts, enriched_at";

async function CompanyContent({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  if (!UUID.test(id)) notFound();
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const canEdit = ws.role !== "viewer";
  // The Directory card's read starts now, alongside the rest, and streams in when it's ready (A12).
  const matches = companyMatches(ws.id, id);
  const [companyRes, peopleRes, timelineRes, runsRes, signalsRes, listsRes, memberRes, currency] = await Promise.all([
    supabase.from("companies").select(COMPANY_COLUMNS).eq("id", id).eq("workspace_id", ws.id).maybeSingle(),
    supabase
      .from("contacts")
      .select("id, full_name, role, seniority, email, email_status, email_check, linkedin_url, consent, consent_source, source, enrichment")
      .eq("company_id", id)
      .eq("workspace_id", ws.id)
      .order("created_at"),
    supabase.from("activities").select("id, title, kind, created_at").eq("company_id", id).eq("workspace_id", ws.id).order("created_at", { ascending: false }).limit(30),
    // The 10 newest runs, each with its own steps embedded (A6: the log used to be the 500 oldest
    // rows for the whole company, so recent runs lost their steps).
    supabase
      .from("enrichment_runs")
      .select("id, trigger, status, cost_credits, summary, error, started_at, enrichment_log(id, contact_id, source, ok, fields, confidence, cost_credits, paid, note, error)")
      .eq("company_id", id)
      .eq("workspace_id", ws.id)
      .order("started_at", { ascending: false })
      .order("id", { referencedTable: "enrichment_log", ascending: true })
      .limit(10)
      .limit(100, { referencedTable: "enrichment_log" }),
    supabase.from("company_signals").select(EVIDENCE_COLUMNS).eq("company_id", id).eq("workspace_id", ws.id).order("detected_at", { ascending: false }).limit(30),
    supabase.from("lead_lists").select("id, name").eq("workspace_id", ws.id).eq("kind", "static").order("name"),
    supabase.from("lead_list_members").select("list_id").eq("workspace_id", ws.id).eq("company_id", id),
    // Only the deal form uses the currency, and only editors see it (A13).
    canEdit ? workspaceCurrency(supabase, ws.id) : Promise.resolve("GBP"),
  ]);
  const c = must(companyRes, "the company");
  if (!c) notFound();
  const people = mustRows(peopleRes, "the company's people");
  const timeline = mustRows(timelineRes, "the company's activity");
  const runs = mustRows(runsRes, "the enrichment history") as unknown as RunRow[];
  const signals = mustRows(signalsRes, "the company's signals") as EvidenceSignal[];
  const memberOf = new Set(mustRows(memberRes, "the company's lists").map((m) => m.list_id as string));
  const lists = mustRows(listsRes, "lists").map((l) => ({ id: l.id as string, name: l.name as string, member: memberOf.has(l.id as string) }));

  const allTech = (c.tech as { name: string; category: string; source?: string }[]) ?? [];
  const tech = allTech.filter((t) => t.source !== "dns" && t.source !== "github");
  const dnsTech = allTech.filter((t) => t.source === "dns");
  const githubTech = allTech.filter((t) => t.source === "github");
  const socials = (c.socials as { network: string; url: string }[]) ?? [];
  const enrichment = (c.enrichment ?? {}) as Record<string, { source: string; confidence?: number; display?: string; phone_type?: string | null; captured_at?: string; reason?: string }>;
  // Common Crawl's link rank for the company's site (saved after enrichment where the rank index is on this computer).
  const rankRow = c.domain
    ? ((await supabase.from("site_metrics").select("data").eq("workspace_id", ws.id).eq("domain", c.domain).eq("source", "commoncrawl").order("day", { ascending: false }).limit(1).maybeSingle()).data?.data as RankRow | undefined)
    : undefined;
  const archived = enrichment.website?.source === "commoncrawl" ? enrichment.website : null;
  const phoneInfo = enrichment.phone?.display && enrichment.phone.phone_type ? PHONE_TYPE[enrichment.phone.phone_type] : null;
  const reasons = ((c.score_reasons as Reason[] | null) ?? []).slice().sort((a, b) => b.max - a.max);
  const pattern = c.email_pattern as { pattern: string; confidence: number } | null;
  const names = new Map(people.map((p) => [p.id, p.full_name]));
  const from = (key: string) => (enrichment[key] ? <span className="text-meta text-fg-2">From {sourceLabel(enrichment[key].source).toLowerCase()}</span> : null);
  const noConsent = people.filter((p) => p.consent === "none").length;
  const values: CompanyValues = {
    id: c.id,
    name: c.name,
    website: c.website,
    email: c.email,
    phone: c.phone,
    address: c.address,
    city: c.city,
    country: c.country,
    category: c.category,
    notes: c.notes,
    domain: c.domain,
  };
  const personOptions = people.map((p) => ({ id: p.id, name: p.full_name || p.email || "Unnamed" }));
  const base = `/app/${slug}/leads`;

  return (
    <>
      <PageHeader
        breadcrumb={[
          { label: "Leads", href: base },
          { label: "Companies", href: `${base}/companies` },
        ]}
        title={c.name}
        tags={
          <>
            {c.fit_score !== null ? (
              <Pill tone={scoreTone(c.fit_score)}>
                <span className="tnum">Score {c.fit_score}</span>
              </Pill>
            ) : null}
            {c.intent_score !== null ? <IntentBadge score={c.intent_score} reasons={c.intent_reasons} /> : null}
          </>
        }
        actions={
          canEdit ? (
            <>
              <CompanyActions slug={slug} company={values} people={personOptions} symbol={currencySymbol(currency)} />
              {c.website ? <EnrichButton slug={slug} id={c.id} label={c.enriched_at ? "Enrich again" : "Find people and emails"} variant={c.enriched_at ? "secondary" : "primary"} /> : null}
            </>
          ) : null
        }
      />
      <PageBody>
        {canEdit && !c.website ? <Banner tone="info">Add their website (Edit details) so climbOS can find people and emails.</Banner> : null}
        <div className="grid gap-section lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="flex min-w-0 flex-col gap-section">
            <EvidencePanel
              slug={slug}
              companyId={c.id}
              score={c.intent_score}
              reasons={c.intent_reasons}
              need={c.intent_need}
              signals={signals}
              hiring={(c.hiring as HiringSummary | null) ?? null}
              canEdit={canEdit}
            />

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
                                <a href={p.linkedin_url} target="_blank" rel="noreferrer" className="shrink-0 text-meta font-normal text-sage hover:underline">
                                  {likely ? "LinkedIn (likely)" : "LinkedIn"}
                                </a>
                              </Tooltip>
                            ) : null}
                          </p>
                          <p className="truncate text-meta text-fg-2">{[p.role ?? "Role unknown", p.seniority].filter(Boolean).join(", ")}</p>
                        </div>
                        <div className="flex min-w-0 flex-col items-start gap-0.5 sm:items-end">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span className="truncate text-ui">{p.email ?? "No email yet"}</span>
                            {badge ? (
                              <Tooltip content={badge.title}>
                                <span className="shrink-0">
                                  <Pill tone={badge.tone}>{badge.label}</Pill>
                                </span>
                              </Tooltip>
                            ) : null}
                          </div>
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

            {runs.length ? (
              <Section title="Enrichment history" card flush>
                <ul>
                  {runs.map((r) => {
                    const steps = r.enrichment_log ?? [];
                    const s = (r.summary ?? {}) as { people_found?: number; emails_found?: number; phones_found?: number; verified?: number };
                    return (
                      <li key={r.id} className="border-t border-line px-4 py-3">
                        <div className="flex flex-wrap items-center gap-2 text-ui">
                          <Pill tone={r.status === "done" ? "good" : r.status === "failed" ? "bad" : "info"}>{r.status === "done" ? "Done" : r.status === "failed" ? "Failed" : "Running"}</Pill>
                          <span className="min-w-0 flex-1">
                            {r.status === "done"
                              ? `${s.people_found ?? 0} ${s.people_found === 1 ? "person" : "people"}, ${s.emails_found ?? 0} email${s.emails_found === 1 ? "" : "s"}${s.phones_found ? `, ${s.phones_found} phone${s.phones_found === 1 ? "" : "s"}` : ""}, ${s.verified ?? 0} verified`
                              : (r.error ?? "In progress")}
                          </span>
                          <span className="text-meta text-fg-2">
                            {r.cost_credits ? `${r.cost_credits} credits` : "Free"}, {(TRIGGER_LABEL[r.trigger] ?? "By hand").toLowerCase()}, {when(r.started_at)}
                          </span>
                        </div>
                        {steps.length ? (
                          <ul className="mt-2 flex flex-col gap-1 border-l border-line pl-3">
                            {steps.map((l) => (
                              <li key={l.id} className="flex flex-wrap items-baseline gap-x-2 text-meta">
                                <span className={l.ok ? "text-fg" : "text-fg-2"}>{sourceLabel(l.source)}</span>
                                {l.contact_id ? <span className="text-fg-2">for {names.get(l.contact_id) ?? "a person"}</span> : null}
                                {l.fields.length ? <span className="text-fg-2">found {l.fields.join(", ")}</span> : null}
                                {l.confidence !== null ? <span className="tnum text-fg-2">{Math.round(Number(l.confidence) * 100)}% sure</span> : null}
                                {l.paid ? <span className="text-amber">{l.cost_credits} credits</span> : null}
                                {l.error ? <span className="text-red">{l.error}</span> : l.note ? <span className="text-fg-2">{l.note}</span> : null}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </Section>
            ) : (
              <p className="text-meta text-fg-2">Not enriched yet. Sources are tried cheapest first: their website, the email pattern, free checks, then a mailbox check.</p>
            )}

            <Section title="Notes and activity" card flush>
              {canEdit ? <CompanyNoteForm slug={slug} companyId={c.id} /> : null}
              <ul>
                {timeline.map((a) => (
                  <li key={a.id} className="flex items-center gap-3 border-t border-line px-4 py-2.5 text-ui">
                    <span className={`size-1.5 shrink-0 rounded-full ${a.kind === "note" ? "bg-sage" : "bg-leaf"}`} />
                    <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{a.title}</span>
                    <span className="shrink-0 text-meta text-fg-2">{when(a.created_at)}</span>
                  </li>
                ))}
                {!timeline.length ? <li className="border-t border-line px-4 py-3 text-ui text-fg-2">Nothing yet. Notes and deal changes show here.</li> : null}
              </ul>
            </Section>
          </div>

          <div className="flex min-w-0 flex-col gap-section">
            <Section
              title="Fit score"
              card
              actions={
                <Link href={`${base}/settings`} className="text-meta text-fg-2 hover:text-fg hover:underline">
                  Change targets
                </Link>
              }
            >
              {c.fit_score !== null ? (
                <p className="flex items-baseline gap-1">
                  <span className="figure text-figure">{c.fit_score}</span>
                  <span className="text-meta text-fg-2">of 100</span>
                </p>
              ) : null}
              {reasons.length ? (
                <ul className="flex flex-col gap-1.5">
                  {reasons.map((r) => (
                    <li key={r.factor} className="flex items-start gap-2 text-meta">
                      <span className={`tnum w-10 shrink-0 text-right ${r.points === r.max ? "text-sage" : "text-fg-2"}`}>
                        {r.points}/{r.max}
                      </span>
                      <span className="text-fg-2">{r.text}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-meta text-fg-2">Enrich the company to score it against your targets.</p>
              )}
            </Section>
            <Section title="Details" card>
              <DetailsList
                items={[
                  {
                    label: "Website",
                    value: c.website ? (
                      <span className="flex min-w-0 flex-col">
                        <a href={c.website} target="_blank" rel="noreferrer" className="flex min-w-0 items-center gap-1 text-sage hover:underline">
                          <span className="truncate">{c.website.replace(/^https?:\/\//, "")}</span> <IconArrowUpRight width={12} height={12} className="shrink-0" />
                        </a>
                        {archived ? (
                          <span className="text-meta text-fg-2">
                            Read from Common Crawl&apos;s copy{archived.captured_at ? ` of ${new Date(archived.captured_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}` : ""}: the site {archived.reason === "blocked" ? "turned our reader away" : "didn't answer"}
                          </span>
                        ) : (
                          from("website")
                        )}
                      </span>
                    ) : null,
                  },
                  {
                    label: "Link rank",
                    value: rankRow?.rank ? (
                      <Tooltip content={`Harmonic centrality rank in Common Crawl's web graph (${rankRow.release}): how well linked the site is by other well-linked sites.`}>
                        <span className="flex flex-col">
                          <span className="tnum">{describeRank(rankRow.rank)}</span>
                          <span className="text-meta text-fg-2">From Common Crawl</span>
                        </span>
                      </Tooltip>
                    ) : rankRow ? (
                      <span className="text-meta text-fg-2">Not in Common Crawl&apos;s web graph yet</span>
                    ) : null,
                  },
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
                  { label: "Address", value: (c.address ?? c.city) ? <span className="flex flex-col"><span>{c.address ?? c.city}</span>{from("address")}</span> : null },
                  { label: "Category", value: c.category ? <span className="flex flex-col"><span>{c.category}</span>{from("category")}</span> : null },
                ]}
              />
            </Section>
            <Section title="Lists" card>
              <CompanyLists slug={slug} companyId={c.id} lists={lists} canEdit={canEdit} />
            </Section>
            <FactsCard facts={(c.facts as CompanyFacts | null) ?? {}} />
            {tech.length || dnsTech.length || githubTech.length ? (
              <Section title={dnsTech.length || githubTech.length ? "Tools they use" : "Tools on their website"} card>
                <div className="flex flex-col gap-3">
                  {tech.length ? (
                    <div className="flex flex-wrap gap-1.5">
                      {tech.map((t) => (
                        <Pill key={t.name}>{t.name}</Pill>
                      ))}
                    </div>
                  ) : null}
                  {dnsTech.length ? (
                    <div className="flex flex-col gap-1.5">
                      <span className="text-meta text-fg-2">From their DNS records</span>
                      <div className="flex flex-wrap gap-1.5">
                        {dnsTech.map((t) => (
                          <Pill key={t.name}>{t.name}</Pill>
                        ))}
                      </div>
                    </div>
                  ) : null}
                  {githubTech.length ? (
                    <div className="flex flex-col gap-1.5">
                      <span className="text-meta text-fg-2">Languages on their GitHub</span>
                      <div className="flex flex-wrap gap-1.5">
                        {githubTech.map((t) => (
                          <Pill key={t.name}>{t.name}</Pill>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              </Section>
            ) : null}
            {socials.length ? (
              <Section title="Profiles linked from their website" card>
                <ul className="-mx-1 flex flex-col">
                  {socials.map((s) => (
                    <li key={s.url}>
                      <a href={s.url} target="_blank" rel="noreferrer" className="flex h-8 items-center rounded-chip px-1 text-ui capitalize hover:bg-hover">
                        {s.network}
                      </a>
                    </li>
                  ))}
                </ul>
              </Section>
            ) : null}
          </div>
        </div>
      </PageBody>
    </>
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

/** True when the person's LinkedIn link came from a web search rather than their company's website. */
function searchedLinkedIn(enrichment: unknown): boolean {
  const e = enrichment as { linkedin_url?: { source?: string } } | null;
  return e?.linkedin_url?.source === "web_search";
}
