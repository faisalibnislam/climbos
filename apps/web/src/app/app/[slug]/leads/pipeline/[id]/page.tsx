import type { Metadata } from "next";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { notFound } from "next/navigation";
import { moveDeal } from "@/app/leads-actions";
import { Card, Pill } from "@/components/ui";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../../page-header";
import { STAGES, money, stageLabel } from "../stages";
import { DealNoteForm } from "./note-form";
import { DeleteDealForm, EditDealForm, type DealValues } from "./deal-forms";
import { Panel } from "../../companies/[id]/company-forms";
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
  const [{ data: d }, { data: timeline }, { data: companies }, { data: people }] = await Promise.all([
    supabase
      .from("deals")
      // "*" picks up the close date and next step once those columns exist.
      .select("*, companies(id, name, domain, city), contacts(id, full_name, email, role, company_id)")
      .eq("workspace_id", ws.id)
      .eq("id", id)
      .maybeSingle(),
    supabase.from("activities").select("id, kind, title, created_at").eq("workspace_id", ws.id).eq("deal_id", id).order("created_at", { ascending: false }).limit(50),
    supabase.from("companies").select("id, name").eq("workspace_id", ws.id).order("name").limit(500),
    supabase.from("contacts").select("id, full_name, email, company_id").eq("workspace_id", ws.id).order("full_name").limit(1000),
  ]);
  if (!d) notFound();
  const company = d.companies as unknown as { id: string; name: string; domain: string | null; city: string | null } | null;
  const contact = d.contacts as unknown as { id: string; full_name: string | null; email: string | null; role: string | null; company_id: string | null } | null;
  const canEdit = ws.role !== "viewer";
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
  const personOptions = (people ?? []).map((p) => ({ id: p.id, name: p.full_name || p.email || "Unnamed", company_id: p.company_id }));
  const contactHref = contact ? (contact.company_id ? `${base}/companies/${contact.company_id}#contact-${contact.id}` : `${base}/contacts#contact-${contact.id}`) : null;

  return (
    <div className="grid gap-6 p-4 sm:p-6 lg:grid-cols-[1fr_300px]">
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-col gap-1">
          <Link href={`${base}/pipeline`} className="w-fit text-xs text-fg-3 hover:text-fg">Pipeline /</Link>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg">{d.title}</h2>
            <Pill tone={stageTone(d.stage)}>{stageLabel(d.stage)}</Pill>
          </div>
        </div>

        {canEdit ? (
          <Card className="flex flex-col gap-2 p-4">
            <p className="text-xs text-fg-3">Stage</p>
            <form action={moveDeal} className="flex flex-wrap gap-1.5" aria-label="Move deal to a stage">
              <input type="hidden" name="id" value={d.id} />
              {STAGES.map((s) => {
                const current = s.key === d.stage;
                return (
                  <button
                    key={s.key}
                    type="submit"
                    name="stage"
                    value={s.key}
                    disabled={current}
                    aria-pressed={current}
                    className={`h-8 rounded-md border px-3 text-xs font-medium ${current ? "border-transparent bg-lime text-lime-ink" : "border-line-2 bg-surface text-fg-2 hover:border-line-3 hover:bg-hover hover:text-fg"}`}
                  >
                    {s.label}
                  </button>
                );
              })}
            </form>
          </Card>
        ) : null}

        <Card className="overflow-hidden">
          <p className="border-b border-line px-4 py-2.5 text-xs font-medium text-fg-2">Activity</p>
          {canEdit ? <DealNoteForm slug={slug} id={d.id} /> : null}
          <ul>
            {(timeline ?? []).map((a) => (
              <li key={a.id} className="flex items-start gap-3 border-b border-line px-4 py-2.5 text-[13px] last:border-0">
                <span className={`mt-1.5 size-1.5 shrink-0 rounded-full ${a.kind === "note" ? "bg-sage" : "bg-leaf"}`} />
                <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{a.kind === "deal.stage" ? `Moved to ${stageLabel(String(a.title).replace(/^Moved to /, ""))}` : a.title}</span>
                <span className="shrink-0 text-xs text-fg-3">{when(a.created_at)}</span>
              </li>
            ))}
            {!timeline?.length ? <li className="px-4 py-6 text-center text-[13px] text-fg-3">Nothing yet. Stage moves and notes show here.</li> : null}
          </ul>
        </Card>
      </div>

      <div className="flex flex-col gap-4">
        <Card className="flex flex-col gap-3 p-4">
          <div className="flex flex-col gap-0.5">
            <span className="text-[11px] text-fg-3">Value</span>
            <span className="figure text-[22px] leading-tight">{d.value_cents ? money(Number(d.value_cents), d.currency) : "–"}</span>
          </div>
          <Row label="Company">
            {company ? <Link href={`${base}/companies/${company.id}`} className="text-sage hover:underline">{company.name}</Link> : "–"}
            {company?.domain || company?.city ? <span className="block text-xs text-fg-3">{company.domain ?? company.city}</span> : null}
          </Row>
          <Row label="Contact">
            {contact && contactHref ? <Link href={contactHref} className="text-sage hover:underline">{contact.full_name || contact.email || "Unnamed contact"}</Link> : "–"}
            {contact?.role ? <span className="block text-xs text-fg-3">{contact.role}</span> : null}
          </Row>
          {values.expected_close_on ? <Row label="Expected to close">{day(values.expected_close_on)}</Row> : null}
          {values.next_step ? <Row label="Next step">{values.next_step}</Row> : null}
          {d.source ? <Row label="Source">{d.source}</Row> : null}
          <Row label="Created">{day(d.created_at)}</Row>
          {d.closed_at ? <Row label={d.stage === "won" ? "Won on" : "Closed on"}>{day(d.closed_at)}</Row> : null}
        </Card>
        {canEdit ? (
          <>
            <Panel label="Edit deal">
              <EditDealForm slug={slug} d={values} companies={companies ?? []} people={personOptions} symbol={currencySymbol(d.currency)} />
            </Panel>
            <Panel label="Delete deal" tone="danger">
              <DeleteDealForm slug={slug} id={d.id} title={d.title} />
            </Panel>
          </>
        ) : null}
      </div>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-[11px] text-fg-3">{label}</span>
      <span className="text-[13px]">{children}</span>
    </div>
  );
}
