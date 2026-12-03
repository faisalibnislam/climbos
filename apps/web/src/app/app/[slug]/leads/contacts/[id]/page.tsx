import type { Metadata } from "next";
import { roleSinceText } from "@climbos/leads/directory-fields";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { CopyMenuItem, DetailsList, PageBody, PageHeader, Pill, PressMenuItem, Section, Tooltip } from "@/components/ui";
import { CopyValue, EmailText } from "@/components/ui/copy-value";
import { ManualRunButtons } from "@/components/manual-run/manual-run-buttons";
import { PeopleAddToCampaign, PeopleAddToList } from "@/components/leads/people-bulk-actions";
import { lastRunLine } from "@/lib/manual-run";
import { must, mustRows } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { CONSENT_LABEL, emailBadge } from "../../companies/score-tone";
import { PageSkeleton } from "../../../page-header";
import { EVIDENCE_COLUMNS, EvidencePanel, type EvidenceSignal } from "../../intent/evidence-panel";
import { IntentBadge } from "../../intent/intent-badge";
import { WebsiteVisits } from "../../intent/website-activity";
import { ErasePersonButton } from "./erase-button";

export const metadata: Metadata = { title: "Person" };

export default function PersonPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} rows={3} />}>
      <PersonContent params={params} />
    </Suspense>
  );
}

async function PersonContent({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const [personRes, signalsRes, listsRes, campaignsRes] = await Promise.all([
    supabase
      .from("contacts")
      .select("id, full_name, role, email, email_status, email_check, phone, linkedin_url, enrichment, consent, consent_source, company_id, intent_score, intent_reasons, enriched_at, job_start_date, companies(name, intent_checked_at)")
      .eq("workspace_id", ws.id)
      .eq("id", id)
      .maybeSingle(),
    supabase.from("company_signals").select(EVIDENCE_COLUMNS).eq("workspace_id", ws.id).eq("contact_id", id).order("detected_at", { ascending: false }).limit(30),
    // Add to list and Add to campaign (owner decision 8): hand-picked lists and campaigns that can still take people, as on People.
    supabase.from("lead_lists").select("name").eq("workspace_id", ws.id).eq("kind", "static").order("created_at", { ascending: false }).limit(50),
    supabase.from("outreach_batches").select("id, name").eq("workspace_id", ws.id).in("status", ["draft", "pending"]).order("created_at", { ascending: false }).limit(50),
  ]);
  const staticLists = ((listsRes.data ?? []) as { name: string }[]).map((l) => l.name);
  const draftCampaigns = (campaignsRes.data ?? []) as { id: string; name: string }[];
  const p = must(personRes, "the person");
  if (!p) notFound();
  const signals = mustRows(signalsRes, "the person's signals") as EvidenceSignal[];
  const company = p.companies as unknown as { name: string; intent_checked_at: string | null } | null;
  const badge = p.email ? emailBadge(p.email_status, p.email_check) : null;
  const name = p.full_name || p.email || "Unnamed";
  // erase_contact allows owners and editors (can_edit_workspace); viewers see no erase action.
  const canErase = ws.role === "owner" || ws.role === "editor";
  const likely = (p.enrichment as { linkedin_url?: { source?: string } } | null)?.linkedin_url?.source === "web_search";
  const base = `/app/${slug}/leads`;

  return (
    <>
      <PageHeader
        breadcrumb={[
          { label: "Leads", href: base },
          { label: "People", href: `${base}/contacts` },
        ]}
        title={name}
        record
        tags={p.intent_score !== null ? <IntentBadge score={p.intent_score} reasons={p.intent_reasons} /> : null}
        description={[p.role, roleSinceText(p.job_start_date as string | null), lastRunLine(p.enriched_at, company?.intent_checked_at)].filter(Boolean).join(" · ")}
        actions={
          canErase ? (
            <>
              {/* Enrich this person (verify their email, look up a missing one with the paid tick); intent is their company's. */}
              <ManualRunButtons slug={slug} target={{ contact_ids: [p.id] }} what={name} count={1} canPay={ws.role === "owner"} enrichedAt={p.enriched_at} kinds={p.company_id ? ["enrich", "intent"] : ["enrich"]}
                // The header's right-click menu in the Mac app: copy the contact details, the runs, Erase.
                contextMenu={{
                  kind: "record",
                  label: `Actions for ${name}`,
                  before: p.email || p.phone || p.linkedin_url ? (
                    <>
                      <CopyMenuItem label="email" value={p.email} />
                      <CopyMenuItem label="phone" value={p.phone} />
                      <CopyMenuItem label="LinkedIn" value={p.linkedin_url} />
                    </>
                  ) : undefined,
                  after: (
                    <PressMenuItem press='[data-record-action="erase-person"]' tone="danger">
                      Erase person…
                    </PressMenuItem>
                  ),
                }}
              />
              <PeopleAddToList slug={slug} contactIds={[p.id]} lists={staticLists} />
              <PeopleAddToCampaign slug={slug} contactIds={[p.id]} campaigns={draftCampaigns} />
              <ErasePersonButton slug={slug} id={p.id} name={name} />
            </>
          ) : null
        }
      />
      <PageBody>
        <div className="grid gap-section lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="flex min-w-0 flex-col gap-section">
            <EvidencePanel slug={slug} title="Engagement" score={p.intent_score} reasons={p.intent_reasons} signals={signals} canEdit={false} />
            <Suspense fallback={null}>
              <WebsiteVisits workspaceId={ws.id} contactId={p.id} />
            </Suspense>
          </div>
          <Section title="Details" card>
            <DetailsList
              items={[
                {
                  label: "Company",
                  value:
                    company && p.company_id ? (
                      <Link href={`${base}/companies/${p.company_id}`} className="text-sage hover:underline">
                        {company.name}
                      </Link>
                    ) : null,
                },
                {
                  label: "Email",
                  value: p.email ? (
                    <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <CopyValue value={p.email} label="email">
                        <EmailText email={p.email} />
                      </CopyValue>
                      {badge ? (
                        <Tooltip content={badge.title}>
                          <span>
                            <Pill tone={badge.tone}>{badge.label}</Pill>
                          </span>
                        </Tooltip>
                      ) : null}
                    </span>
                  ) : null,
                },
                { label: "Phone", value: p.phone ? <PhoneValue phone={p.phone} check={(p.enrichment as Record<string, PhoneCheck> | null)?.phone ?? null} /> : null },
                {
                  label: "LinkedIn",
                  value: p.linkedin_url ? (
                    <span className="flex flex-col">
                      <CopyValue value={p.linkedin_url} label="LinkedIn address" open={p.linkedin_url}>
                        <a href={p.linkedin_url} target="_blank" rel="noreferrer" className="min-w-0 text-sage [overflow-wrap:anywhere] hover:underline">
                          {p.linkedin_url.replace(/^https?:\/\/(www\.)?/, "")}
                        </a>
                      </CopyValue>
                      {likely ? <span className="text-meta text-fg-2">Likely profile, found by web search. Check it&apos;s them.</span> : null}
                    </span>
                  ) : null,
                },
                {
                  label: "Permission to email",
                  value: (
                    <span className="flex flex-col">
                      <span>{CONSENT_LABEL[p.consent] ?? p.consent}</span>
                      {p.consent_source ? <span className="text-meta text-fg-2">{p.consent_source}</span> : null}
                    </span>
                  ),
                },
              ]}
            />
          </Section>
        </div>
      </PageBody>
    </>
  );
}

type PhoneCheck = { display?: string; phone_type?: string | null; valid?: boolean };
const PHONE_TYPE: Record<string, string> = { mobile: "Mobile", fixed_line: "Landline", fixed_line_or_mobile: "Landline or mobile", toll_free: "Toll-free", voip: "Internet phone" };

/** The phone as checked (display form and line type), or marked when it failed the check. */
function PhoneValue({ phone, check }: { phone: string; check: PhoneCheck | null }) {
  const note = check?.valid === false ? "Didn't pass the phone check" : check?.phone_type ? (PHONE_TYPE[check.phone_type] ?? null) : null;
  return (
    <span className="flex flex-col">
      <CopyValue value={check?.display ?? phone} label="phone">
        <span className="min-w-0 tnum">{check?.display ?? phone}</span>
      </CopyValue>
      {note ? <span className="text-meta text-fg-2">{note}</span> : null}
    </span>
  );
}
