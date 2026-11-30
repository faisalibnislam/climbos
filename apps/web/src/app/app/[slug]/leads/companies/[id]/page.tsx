import type { Metadata } from "next";
import type { CompanyFacts, HiringSummary } from "@climbos/leads";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { EnrichButton } from "../enrich-button";
import { Card, Disclosure, Pill, Tooltip } from "@/components/ui";
import { IconArrowUpRight } from "@/components/icons";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { formatDateTime } from "@/lib/format";
import { companyMatches } from "@/lib/directory";
import { DirectoryResults } from "../../directory/directory-results";
import { PageSkeleton } from "../../../page-header";
import { ScrollToHash } from "../../../scroll-to-hash";
import { CONSENT_LABEL, emailBadge, scoreTone } from "../score-tone";
import { currencySymbol, workspaceCurrency } from "../../currency";
import { ErasePersonForm } from "../../contacts/erase-person-form";
import { FactsCard } from "./signal-cards";
import { EVIDENCE_COLUMNS, EvidencePanel, type EvidenceSignal } from "../../intent/evidence-panel";
import { IntentBadge } from "../../intent/intent-badge";
import { AddPersonForm, CompanyDealForm, CompanyNoteForm, DeleteCompanyForm, EditCompanyForm, Panel, type CompanyValues } from "./company-forms";

export const metadata: Metadata = { title: "Company" };
export const maxDuration = 60;

export default function CompanyPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <CompanyContent params={params} />
    </Suspense>
  );
}

const when = (iso: string) => formatDateTime(iso);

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
};
const sourceLabel = (s: string) => SOURCE_LABEL[s] ?? s;
const TRIGGER_LABEL: Record<string, string> = { manual: "By hand", bulk: "Several at once", import: "After an import", auto: "Automatic" };

type Reason = { factor: string; points: number; max: number; text: string };
type LogRow = { id: number; run_id: string; contact_id: string | null; source: string; ok: boolean; fields: string[]; confidence: number | null; cost_credits: number; paid: boolean; note: string | null; error: string | null };
type EmailCheck = { source?: string; confidence?: number; catch_all?: boolean | null } | null;

async function CompanyContent({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const [{ data: c }, { data: people }, { data: timeline }, { data: runs }, { data: log }, { data: signals }, currency] = await Promise.all([
    supabase.from("companies").select("*").eq("id", id).eq("workspace_id", ws.id).maybeSingle(),
    supabase
      .from("contacts")
      .select("id, full_name, role, seniority, email, email_status, email_check, linkedin_url, consent, consent_source, source, enrichment")
      .eq("company_id", id)
      .eq("workspace_id", ws.id)
      .order("created_at"),
    supabase.from("activities").select("id, title, kind, created_at").eq("company_id", id).eq("workspace_id", ws.id).order("created_at", { ascending: false }).limit(30),
    supabase.from("enrichment_runs").select("id, trigger, status, cost_credits, summary, error, started_at").eq("company_id", id).eq("workspace_id", ws.id).order("started_at", { ascending: false }).limit(10),
    supabase.from("enrichment_log").select("id, run_id, contact_id, source, ok, fields, confidence, cost_credits, paid, note, error").eq("company_id", id).eq("workspace_id", ws.id).order("id").limit(500),
    supabase.from("company_signals").select(EVIDENCE_COLUMNS).eq("company_id", id).eq("workspace_id", ws.id).order("detected_at", { ascending: false }).limit(30),
    workspaceCurrency(supabase, ws.id),
  ]);
  if (!c) notFound();
  const tech = (c.tech as { name: string; category: string }[]) ?? [];
  const socials = (c.socials as { network: string; url: string }[]) ?? [];
  const enrichment = (c.enrichment ?? {}) as Record<string, { source: string; confidence?: number }>;
  const reasons = ((c.score_reasons as Reason[] | null) ?? []).slice().sort((a, b) => b.max - a.max);
  const pattern = c.email_pattern as { pattern: string; confidence: number } | null;
  const names = new Map((people ?? []).map((p) => [p.id, p.full_name]));
  const logByRun = new Map<string, LogRow[]>();
  for (const l of (log ?? []) as LogRow[]) logByRun.set(l.run_id, [...(logByRun.get(l.run_id) ?? []), l]);
  const fields: [string, string | null, string][] = [
    ["Website", c.website, "website"],
    ["Email", c.email, "email"],
    ["Phone", c.phone, "phone"],
    ["Address", c.address ?? c.city, "address"],
    ["Category", c.category, "category"],
  ];
  const noConsent = (people ?? []).filter((p) => p.consent === "none").length;
  const canEdit = ws.role !== "viewer";
  const values: CompanyValues = {
    id: c.id, name: c.name, website: c.website, email: c.email, phone: c.phone, address: c.address,
    city: c.city, country: c.country, category: c.category, notes: c.notes, domain: c.domain,
  };
  const personOptions = (people ?? []).map((p) => ({ id: p.id, name: p.full_name || p.email || "Unnamed" }));

  return (
    <div className="grid gap-6 p-4 sm:p-6 lg:grid-cols-[1fr_320px]">
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <Link href={`/app/${slug}/leads/companies`} className="text-xs text-fg-3 hover:text-fg">Companies /</Link>
            <h2 className="flex flex-wrap items-center gap-2 text-lg">{c.name} <IntentBadge score={c.intent_score} reasons={c.intent_reasons} /></h2>
          </div>
          {canEdit && c.website ? (
            <EnrichButton slug={slug} id={c.id} label={c.enriched_at ? "Enrich again" : "Find people and emails"} variant={c.enriched_at ? "secondary" : "primary"} />
          ) : canEdit ? (
            <a href="#edit-details" className="text-xs text-fg-2 hover:text-fg hover:underline">Add their website to find people and emails</a>
          ) : null}
        </div>

        <EvidencePanel
          slug={slug}
          companyId={c.id}
          score={c.intent_score}
          reasons={c.intent_reasons}
          need={c.intent_need}
          signals={(signals ?? []) as EvidenceSignal[]}
          hiring={(c.hiring as HiringSummary | null) ?? null}
          canEdit={canEdit}
        />

        <Card className="overflow-hidden">
          <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
            <p className="text-xs font-medium text-fg-2">People <span className="tnum text-fg-2">{people?.length ?? 0}</span></p>
            {pattern ? <p className="text-xs text-fg-2">Emails look like <span className="font-mono">{pattern.pattern}@{c.domain}</span> ({Math.round(pattern.confidence * 100)}% sure)</p> : null}
          </div>
          {noConsent ? (
            <p className="border-b border-line bg-amber-soft px-4 py-2 text-xs text-amber">
              {noConsent === people?.length ? "None of these people have" : `${noConsent} of these people haven't`} agreed to hear from you. They are business contacts from public sources: they can&apos;t join email journeys, and any outreach needs an approved batch that follows the country rules.
            </p>
          ) : null}
          {people?.length ? (
            <ul>
              {people.map((p) => {
                const check = p.email_check as EmailCheck;
                const badge = p.email ? emailBadge(p.email_status, p.email_check) : null;
                const src = (p.enrichment as Record<string, { source?: string }> | null)?.email?.source ?? check?.source ?? null;
                return (
                  <li key={p.id} id={`contact-${p.id}`} className="flex scroll-mt-20 flex-wrap items-center gap-3 border-b border-line px-4 py-2.5 outline-none last:border-0 hover:bg-hover target:bg-sage-soft">
                    <span className="grid size-7 place-items-center rounded-full bg-sage-soft text-xs font-semibold text-sage">{(p.full_name ?? "?").slice(0, 1)}</span>
                    <div className="min-w-0 flex-1">
                      <p className="flex items-center gap-1.5 truncate text-[13px] font-medium">
                        <Link href={`/app/${slug}/leads/contacts/${p.id}`} className="hover:underline">{p.full_name ?? "Unnamed"}</Link>
                        {p.linkedin_url ? (
                          <Tooltip content={searchedLinkedIn(p.enrichment) ? "Found by web search: likely this person. Check before you rely on it." : undefined}>
                            <a href={p.linkedin_url} target="_blank" rel="noreferrer" className="text-[11px] font-normal text-blue hover:underline">
                              {searchedLinkedIn(p.enrichment) ? "LinkedIn (likely)" : "LinkedIn"}
                            </a>
                          </Tooltip>
                        ) : null}
                      </p>
                      <p className="truncate text-xs text-fg-2">{[p.role ?? "Role unknown", p.seniority].filter(Boolean).join(" · ")}</p>
                    </div>
                    <div className="flex flex-col items-end gap-0.5">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-xs">{p.email ?? "No email yet"}</span>
                        {badge ? <Tooltip content={badge.title}><span><Pill tone={badge.tone}>{badge.label}</Pill></span></Tooltip> : null}
                      </div>
                      <p className="text-[11px] text-fg-2">
                        {src ? `${sourceLabel(src)}${check?.confidence !== undefined ? ` · ${Math.round(check.confidence * 100)}%` : ""}` : null}
                        {check?.catch_all ? " · accepts any address" : ""}
                        {" · "}
                        <Tooltip content={p.consent_source ?? undefined}><span className={p.consent === "none" ? "text-amber" : "text-sage"}>{CONSENT_LABEL[p.consent] ?? p.consent}</span></Tooltip>
                      </p>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="px-4 py-6 text-center text-[13px] text-fg-2">No people yet. Find them on the company&apos;s own website, or add someone you know.</p>
          )}
          {canEdit ? (
            <Disclosure
              className="border-t border-line"
              summaryClassName="rounded-none px-4 py-2.5 text-[13px] font-medium text-fg-2 hover:bg-hover hover:text-fg"
              chevron={false}
              summary="+ Add person"
            >
              <div className="border-t border-line p-4"><AddPersonForm slug={slug} companyId={c.id} /></div>
            </Disclosure>
          ) : null}
        </Card>
        <ScrollToHash />

        {c.domain ? (
          <Suspense fallback={null}>
            <DirectoryMatches slug={slug} ws={ws.id} company={c.id} canEdit={canEdit} />
          </Suspense>
        ) : null}

        <Card className="overflow-hidden">
          <p className="border-b border-line px-4 py-2.5 text-xs font-medium text-fg-2">Enrichment history</p>
          {runs?.length ? (
            <ul>
              {runs.map((r) => {
                const steps = logByRun.get(r.id) ?? [];
                const s = (r.summary ?? {}) as { people_found?: number; emails_found?: number; phones_found?: number; verified?: number; score?: number };
                return (
                  <li key={r.id} className="border-b border-line px-4 py-3 last:border-0">
                    <div className="flex flex-wrap items-center gap-2 text-[13px]">
                      <Pill tone={r.status === "done" ? "good" : r.status === "failed" ? "bad" : "info"}>{r.status === "done" ? "Done" : r.status === "failed" ? "Failed" : "Running"}</Pill>
                      <span className="flex-1">
                        {r.status === "done"
                          ? `${s.people_found ?? 0} ${s.people_found === 1 ? "person" : "people"}, ${s.emails_found ?? 0} email${s.emails_found === 1 ? "" : "s"}${s.phones_found ? `, ${s.phones_found} phone${s.phones_found === 1 ? "" : "s"}` : ""}, ${s.verified ?? 0} verified`
                          : (r.error ?? "In progress")}
                      </span>
                      <span className="text-xs text-fg-2">{r.cost_credits ? `${r.cost_credits} credits · ` : "Free · "}{TRIGGER_LABEL[r.trigger] ?? "By hand"} · {when(r.started_at)}</span>
                    </div>
                    {steps.length ? (
                      <ul className="mt-2 flex flex-col gap-1 border-l border-line pl-3">
                        {steps.map((l) => (
                          <li key={l.id} className="flex flex-wrap items-baseline gap-x-2 text-xs">
                            <span className={l.ok ? "text-fg" : "text-fg-2"}>{sourceLabel(l.source)}</span>
                            {l.contact_id ? <span className="text-fg-2">for {names.get(l.contact_id) ?? "a person"}</span> : null}
                            {l.fields.length ? <span className="text-fg-2">· {l.fields.join(", ")}</span> : null}
                            {l.confidence !== null ? <span className="tnum text-fg-2">· {Math.round(Number(l.confidence) * 100)}%</span> : null}
                            {l.paid ? <span className="text-amber">· {l.cost_credits} credits</span> : null}
                            {l.error ? <span className="text-red">· {l.error}</span> : l.note ? <span className="text-fg-2">· {l.note}</span> : null}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="px-4 py-6 text-center text-[13px] text-fg-2">Not enriched yet. Sources are tried cheapest first: their website, the email pattern, free checks, then a mailbox check.</p>
          )}
        </Card>

        <Card className="overflow-hidden">
          <p className="border-b border-line px-4 py-2.5 text-xs font-medium text-fg-2">Notes and activity</p>
          {canEdit ? <CompanyNoteForm slug={slug} companyId={c.id} /> : null}
          <ul>
            {(timeline ?? []).map((a) => (
              <li key={a.id} className="flex items-center gap-3 border-b border-line px-4 py-2.5 text-[13px] last:border-0">
                <span className={`size-1.5 shrink-0 rounded-full ${a.kind === "note" ? "bg-sage" : "bg-leaf"}`} />
                <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{a.title}</span>
                <span className="text-xs text-fg-2">{when(a.created_at)}</span>
              </li>
            ))}
            {!timeline?.length ? <li className="px-4 py-6 text-center text-[13px] text-fg-2">Nothing yet. Notes and deal changes show here.</li> : null}
          </ul>
        </Card>
      </div>

      <div className="flex flex-col gap-4">
        <Card className="flex flex-col gap-3 p-4">
          <div className="flex items-center justify-between">
            <p className="text-xs text-fg-2">Fit score</p>
            {c.fit_score !== null ? <Pill tone={scoreTone(c.fit_score)}><span className="tnum">{c.fit_score} / 100</span></Pill> : <span className="text-xs text-fg-2">Not scored</span>}
          </div>
          {reasons.length ? (
            <ul className="flex flex-col gap-1.5">
              {reasons.map((r) => (
                <li key={r.factor} className="flex items-start gap-2 text-xs">
                  <span className={`tnum w-10 shrink-0 text-right ${r.points === r.max ? "text-sage" : r.points === 0 ? "text-fg-2" : "text-fg-2"}`}>{r.points}/{r.max}</span>
                  <span className="text-fg-2">{r.text}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-fg-2">Enrich the company to score it against your targets.</p>
          )}
          <Link href={`/app/${slug}/leads/settings`} className="text-xs text-fg-3 hover:text-fg hover:underline">Change scoring targets</Link>
        </Card>
        <Card className="flex flex-col gap-3 p-4">
          <p className="text-xs font-medium text-fg-2">Details</p>
          {fields.map(([label, value, key]) => (
            <div key={label} className="flex flex-col gap-0.5">
              <span className="text-[11px] text-fg-2">{label}{enrichment[key] ? ` · from ${sourceLabel(enrichment[key].source).toLowerCase()}` : ""}</span>
              {value && key === "website" ? (
                <a href={value} target="_blank" rel="noreferrer" className="flex items-center gap-1 truncate text-[13px] text-sage hover:underline">{value.replace(/^https?:\/\//, "")} <IconArrowUpRight width={12} height={12} /></a>
              ) : (
                <span className="truncate text-[13px]">{value ?? "–"}</span>
              )}
            </div>
          ))}
        </Card>
        <FactsCard facts={(c.facts as CompanyFacts | null) ?? {}} />
        {canEdit ? (
          <div className="flex flex-col gap-2">
            <Panel id="edit-details" label="Edit details">
              <EditCompanyForm slug={slug} c={values} />
            </Panel>
            <Panel label="Create deal">
              <CompanyDealForm slug={slug} companyId={c.id} companyName={c.name} people={personOptions} symbol={currencySymbol(currency)} />
            </Panel>
          </div>
        ) : null}
        {tech.length ? (
          <Card className="flex flex-col gap-2 p-4">
            <p className="text-xs text-fg-2">Tools on their website</p>
            <div className="flex flex-wrap gap-1.5">{tech.map((t) => <Pill key={t.name} tone="info">{t.name}</Pill>)}</div>
          </Card>
        ) : null}
        {socials.length ? (
          <Card className="flex flex-col gap-1 p-4">
            <p className="text-xs text-fg-2">Profiles linked from their website</p>
            {socials.map((s) => (
              <a key={s.url} href={s.url} target="_blank" rel="noreferrer" className="truncate rounded-md px-1 py-1 text-[13px] capitalize hover:bg-hover">{s.network}</a>
            ))}
          </Card>
        ) : null}
        {canEdit && personOptions.length ? (
          <Panel label="Erase a person" tone="danger">
            <ErasePersonForm slug={slug} people={personOptions} pick />
          </Panel>
        ) : null}
        {canEdit ? (
          <Panel label="Delete company" tone="danger">
            <DeleteCompanyForm slug={slug} c={values} people={people?.length ?? 0} />
          </Panel>
        ) : null}
      </div>
    </div>
  );
}

/** People at this company's domain in the climbOS Directory (none when it is turned off). */
async function DirectoryMatches({ slug, ws, company, canEdit }: { slug: string; ws: string; company: string; canEdit: boolean }) {
  const m = await companyMatches(ws, company);
  if (!m?.total || !m.domain) return null;
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5">
        <p className="text-xs font-medium text-fg-2">
          {m.total.toLocaleString("en-GB")} {m.total === 1 ? "person" : "people"} at this company in the climbOS Directory
        </p>
        <Link href={`/app/${slug}/leads/directory?company=${encodeURIComponent(m.domain)}`} className="text-xs text-fg-3 hover:text-fg hover:underline">
          See all in the Directory
        </Link>
      </div>
      {m.people.length ? (
        <DirectoryResults slug={slug} people={m.people} canAdd={canEdit} showCompany={false} />
      ) : (
        <p className="px-4 py-4 text-center text-[13px] text-fg-2">They are all in your leads already.</p>
      )}
    </Card>
  );
}

/** True when the person's LinkedIn link came from a web search rather than their company's website. */
function searchedLinkedIn(enrichment: unknown): boolean {
  const e = enrichment as { linkedin_url?: { source?: string } } | null;
  return e?.linkedin_url?.source === "web_search";
}
