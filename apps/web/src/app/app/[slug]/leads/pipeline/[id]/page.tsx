import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { DetailsList, PageBody, PageHeader, Pill, Section } from "@/components/ui";
import { must, mustRows } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../../page-header";
import { money, stageLabel } from "../stages";
import { DealNoteForm } from "./note-form";
import { DeleteDealButton, EditDealForm, StagePicker, type DealValues } from "./deal-forms";
import { currencySymbol } from "../../currency";
import { formatDate, formatDateTime } from "@/lib/format";

export const metadata: Metadata = { title: "Deal" };

export default function DealPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <DealContent params={params} />
    </Suspense>
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const when = (iso: string) => formatDateTime(iso);
const day = (iso: string) => formatDate(iso);
const stageTone = (stage: string) => (stage === "won" ? "good" : stage === "lost" ? "bad" : "info");

async function DealContent({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  if (!UUID.test(id)) notFound();
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const canEdit = ws.role !== "viewer";
  const none = Promise.resolve({ data: [], error: null });
  const [dealRes, timelineRes, companiesRes, peopleRes] = await Promise.all([
    supabase
      .from("deals")
      // "*" picks up the close date and next step once those columns exist.
      .select("*, companies(id, name, domain, city), contacts(id, full_name, email, role, company_id)")
      .eq("workspace_id", ws.id)
      .eq("id", id)
      .maybeSingle(),
    supabase.from("activities").select("id, kind, title, created_at").eq("workspace_id", ws.id).eq("deal_id", id).order("created_at", { ascending: false }).limit(50),
    // The edit form's pickers: viewers can't edit, so they don't download them (A4).
    canEdit ? supabase.from("companies").select("id, name").eq("workspace_id", ws.id).is("removed_at", null).order("name").limit(500) : none,
    canEdit ? supabase.from("contacts").select("id, full_name, email, company_id").eq("workspace_id", ws.id).order("full_name").limit(1000) : none,
  ]);
  const d = must(dealRes, "the deal");
  if (!d) notFound();
  const timeline = mustRows(timelineRes, "the deal's activity");
  const company = d.companies as unknown as { id: string; name: string; domain: string | null; city: string | null } | null;
  const contact = d.contacts as unknown as { id: string; full_name: string | null; email: string | null; role: string | null; company_id: string | null } | null;
  const base = `/app/${slug}/leads`;
  const hasPlanFields = Object.hasOwn(d, "next_step");
  const values: DealValues = {
    id: d.id,
    title: d.title,
    value: d.value_cents ? String(Number(d.value_cents) / 100) : "",
    company_id: d.company_id,
    contact_id: d.contact_id,
    expected_close_on: (d.expected_close_on as string | null | undefined) ?? null,
    next_step: (d.next_step as string | null | undefined) ?? null,
    hasPlanFields,
  };
  // The linked company and person are always offered, even past the pickers' limits.
  const companies = (companiesRes.data ?? []) as { id: string; name: string }[];
  if (company && !companies.some((c) => c.id === company.id)) companies.unshift({ id: company.id, name: company.name });
  const people = (peopleRes.data ?? []) as { id: string; full_name: string | null; email: string | null; company_id: string | null }[];
  if (contact && !people.some((p) => p.id === contact.id)) people.unshift(contact);
  const personOptions = people.map((p) => ({ id: p.id, name: p.full_name || p.email || "Unnamed", company_id: p.company_id }));

  return (
    <>
      <PageHeader
        breadcrumb={[
          { label: "Leads", href: base },
          { label: "Pipeline", href: `${base}/pipeline` },
        ]}
        title={d.title}
        tags={<Pill tone={stageTone(d.stage)}>{stageLabel(d.stage)}</Pill>}
        actions={canEdit ? <DeleteDealButton slug={slug} id={d.id} title={d.title} /> : null}
      />
      <PageBody>
        <div className="grid gap-section lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="flex min-w-0 flex-col gap-section">
            {canEdit ? (
              <Section title="Stage">
                <StagePicker slug={slug} id={d.id} stage={d.stage} />
              </Section>
            ) : null}
            <Section title="Activity" card flush>
              {canEdit ? <DealNoteForm slug={slug} id={d.id} /> : null}
              <ul>
                {timeline.map((a) => (
                  <li key={a.id} className="flex items-start gap-3 border-t border-line px-4 py-2.5 text-ui">
                    <span className={`mt-1.5 size-1.5 shrink-0 rounded-full ${a.kind === "note" ? "bg-sage" : "bg-leaf"}`} />
                    <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{a.kind === "deal.stage" ? `Moved to ${stageLabel(String(a.title).replace(/^Moved to /, ""))}` : a.title}</span>
                    <span className="shrink-0 text-meta text-fg-2">{when(a.created_at)}</span>
                  </li>
                ))}
                {!timeline.length ? <li className="border-t border-line px-4 py-6 text-center text-ui text-fg-2">Nothing yet. Stage moves and notes show here.</li> : null}
              </ul>
            </Section>
          </div>

          <div className="flex min-w-0 flex-col gap-section">
            <Section title="Details" card>
              <DetailsList
                items={[
                  { label: "Value", value: d.value_cents ? <span className="tnum">{money(Number(d.value_cents), d.currency)}</span> : null },
                  {
                    label: "Company",
                    value: company ? (
                      <Link href={`${base}/companies/${company.id}`} className="text-sage hover:underline">
                        {company.name}
                      </Link>
                    ) : null,
                  },
                  {
                    label: "Person",
                    value: contact ? (
                      <Link href={`${base}/contacts/${contact.id}`} className="text-sage hover:underline">
                        {contact.full_name || contact.email || "Unnamed"}
                      </Link>
                    ) : null,
                  },
                  ...(values.expected_close_on ? [{ label: "Expected to close", value: day(values.expected_close_on) }] : []),
                  ...(values.next_step ? [{ label: "Next step", value: values.next_step }] : []),
                  ...(d.source ? [{ label: "Source", value: d.source as string }] : []),
                  { label: "Created", value: day(d.created_at) },
                  ...(d.closed_at ? [{ label: d.stage === "won" ? "Won on" : "Closed on", value: day(d.closed_at) }] : []),
                ]}
              />
            </Section>
            {canEdit ? (
              <Section title="Edit deal" card>
                <EditDealForm slug={slug} d={values} companies={companies} people={personOptions} symbol={currencySymbol(d.currency)} />
              </Section>
            ) : null}
          </div>
        </div>
      </PageBody>
    </>
  );
}
