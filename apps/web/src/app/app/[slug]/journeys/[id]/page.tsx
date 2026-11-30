import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { audienceCountOf, audienceJson } from "@climbos/runs";
import { addStep, deleteJourney, deleteStep, pauseJourney, stopEnrollment } from "@/app/journey-actions";
import { Banner, DataTable, EmptyState, FilterTag, PageBody, Pill, Section, Select, Skeleton, inputClass, type Column } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { IconPlus, IconSearch, IconUsers, IconX } from "@/components/icons";
import { senderDefaults } from "@/lib/sender-defaults";
import { SenderDetailsPrompt } from "@/components/sender-details-prompt";
import { formatDateTime } from "@/lib/format";
import { must, mustCount, mustRows } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { journeyFromRows, preview, waitLabel, type JourneyRow, type StepRow } from "@/lib/journeys";
import { PageHeader, PageSkeleton } from "../../page-header";
import { ActivateForm, EnrollForm, SettingsForm, StepForm } from "./forms";
import { timeZoneOptions } from "@/lib/business-profile";
import { journeySendingOn, SendingStatus } from "../sending-status";

export const metadata: Metadata = { title: "Journey" };

type Params = Promise<{ slug: string; id: string }>;
type Search = Promise<Record<string, string | string[] | undefined>>;

export default function JourneyPage({ params, searchParams }: { params: Params; searchParams: Search }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} />}>
      <JourneyContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const statusTone = { draft: "neutral", active: "good", paused: "warn" } as const;
const statusLabel = { draft: "Draft", active: "On", paused: "Paused" } as const;
const receiptTone = { queued: "info", sent: "good", skipped: "neutral", failed: "bad", bounced: "bad", complained: "bad" } as const;
const receiptLabel: Record<string, string> = { queued: "Waiting to send", sent: "Sent", skipped: "Skipped", failed: "Failed", bounced: "Bounced", complained: "Marked as spam" };
const enrollmentLabel: Record<string, string> = { active: "In progress", completed: "Finished", stopped: "Removed", unsubscribed: "Unsubscribed", failed: "Failed" };
const enrollmentTone = { active: "good", completed: "neutral", stopped: "warn", unsubscribed: "neutral", failed: "bad" } as const;
const conditionLabel: Record<string, string> = { always: "", not_purchased: "if they haven't bought", not_opened: "if they didn't open the last one" };
const CONSENT = [
  { value: "", label: "Any permission" },
  { value: "opted_in", label: "Opted in" },
  { value: "customer", label: "Customer" },
  { value: "legitimate_interest", label: "Business interest" },
  { value: "none", label: "No consent yet" },
];
const KIND = [
  { value: "", label: "Businesses and consumers" },
  { value: "business", label: "Businesses" },
  { value: "consumer", label: "Consumers" },
];
const one = (v: string | string[] | undefined, max = 100) => (Array.isArray(v) ? v[0] : v ?? "").trim().slice(0, max);
const plural = (n: number, a: string, b: string) => `${n.toLocaleString("en-GB")} ${n === 1 ? a : b}`;

type Enrollment = { id: string; state: string; state_reason: string | null; next_send_at: string | null; contacts: { full_name: string | null; email: string | null } | null };
type Receipt = { id: string; to_address: string; subject: string | null; status: string; reason: string | null; created_at: string; sent_at: string | null };
type Filter = { q: string; consent: string; kind: string };

async function JourneyContent({ params, searchParams }: { params: Params; searchParams: Search }) {
  const { slug, id } = await params;
  const sp = await searchParams;
  const ws = await workspaceBySlug(slug);
  if (!ws || !UUID.test(id)) notFound();
  const supabase = await createClient();
  // One round: the journey with its approval, the steps, the people in it, the
  // messages and the sender defaults (shared with SenderDetailsPrompt). Who the
  // journey can reach is counted in the database and streams in below.
  const [journeyRes, stepsRes, enrollmentsRes, activeRes, receiptsRes, profile] = await Promise.all([
    supabase.from("journeys").select("*, activation:approvals!activation_approval_id(id, status)").eq("id", id).eq("workspace_id", ws.id).maybeSingle(),
    supabase.from("journey_steps").select("id, position, wait_hours, subject, body, condition").eq("journey_id", id).order("position").order("created_at"),
    supabase
      .from("journey_enrollments")
      .select("id, state, state_reason, next_send_at, contacts(full_name, email)")
      .eq("journey_id", id)
      .order("created_at", { ascending: false })
      .limit(100),
    supabase.from("journey_enrollments").select("id", { count: "exact", head: true }).eq("journey_id", id).eq("state", "active"),
    supabase.from("message_receipts").select("id, to_address, subject, status, reason, created_at, sent_at").eq("journey_id", id).order("created_at", { ascending: false }).limit(25),
    senderDefaults(ws.id),
  ]);
  const j = must(journeyRes, "this journey", null) as (JourneyRow & { activation: { id: string; status: string } | null }) | null;
  if (!j) notFound();
  const journey = j as JourneyRow;
  const steps = mustRows(stepsRes, "the journey's emails") as StepRow[];
  const enrollments = mustRows(enrollmentsRes, "the people in this journey") as unknown as Enrollment[];
  const activeCount = mustCount(activeRes, "the people in this journey");
  const receipts = mustRows(receiptsRes, "messages") as Receipt[];

  const model = journeyFromRows(journey, steps, ws.name, profile);
  const canEdit = ws.role !== "viewer";
  const locked = !canEdit || journey.status === "active";
  const waiting = j.activation?.status === "pending";
  const appUrl = process.env.APP_URL || "https://climbos.app";
  const filter: Filter = { q: one(sp.q), consent: one(sp.consent, 30), kind: one(sp.kind, 20) };
  const base = `/app/${slug}/journeys/${id}`;

  const enrollmentColumns: Column<Enrollment>[] = [
    {
      key: "person",
      header: "Person",
      cell: (e) => (
        <span className="flex min-w-0 flex-col">
          <span className="font-medium">{e.contacts?.full_name || e.contacts?.email || "Someone"}</span>
          {e.contacts?.full_name && e.contacts.email ? <span className="truncate text-meta font-normal text-fg-2">{e.contacts.email}</span> : null}
        </span>
      ),
    },
    {
      key: "state",
      header: "State",
      width: "w-56",
      cell: (e) => (
        <span className="flex flex-col items-start gap-0.5">
          <Pill tone={enrollmentTone[e.state as keyof typeof enrollmentTone] ?? "neutral"}>{enrollmentLabel[e.state] ?? "In progress"}</Pill>
          {e.state_reason ? <span className="line-clamp-2 text-meta text-fg-2">{e.state_reason}</span> : null}
        </span>
      ),
    },
    { key: "next", header: "Next email", width: "w-48", priority: 2, cell: (e) => (e.state === "active" ? formatDateTime(e.next_send_at) : null) },
  ];
  const receiptColumns: Column<Receipt>[] = [
    { key: "to", header: "To", cell: (r) => <span className="font-mono text-code font-normal">{r.to_address}</span> },
    { key: "subject", header: "Subject", priority: 2, cell: (r) => r.subject },
    {
      key: "status",
      header: "Status",
      width: "w-48",
      cell: (r) => (
        <span className="flex flex-col items-start gap-0.5">
          <Pill tone={receiptTone[r.status as keyof typeof receiptTone] ?? "neutral"}>{receiptLabel[r.status] ?? "Sent"}</Pill>
          {r.reason ? <span className="line-clamp-2 text-meta text-fg-2">{r.reason}</span> : null}
        </span>
      ),
    },
    { key: "when", header: "When", width: "w-44", priority: 3, cell: (r) => formatDateTime(r.sent_at ?? r.created_at) },
  ];

  return (
    <>
      <PageHeader
        breadcrumb={[{ label: "Journeys", href: `/app/${slug}/journeys` }]}
        title={journey.name}
        tags={
          <>
            <Pill tone={statusTone[journey.status]}>{statusLabel[journey.status]}</Pill>
            {waiting ? (
              <Link href={`/app/${slug}/approvals`} className="rounded-chip">
                <Pill tone="info">Waiting for approval</Pill>
              </Link>
            ) : null}
          </>
        }
        description={`${plural(steps.length, "email", "emails")}, ${plural(activeCount, "person", "people")} in progress`}
        actions={
          <>
            {canEdit && journey.status === "active" ? (
              <form action={pauseJourney}>
                <input type="hidden" name="slug" value={slug} />
                <input type="hidden" name="id" value={id} />
                <SubmitButton variant="secondary">Pause</SubmitButton>
              </form>
            ) : null}
            {canEdit && journey.status !== "active" && !waiting ? <ActivateForm slug={slug} id={id} label={journey.status === "paused" ? "Ask to turn back on" : "Send for approval"} /> : null}
          </>
        }
      />
      <PageBody width="dashboard">
        <SendingStatus on={journeySendingOn()} />
        {journey.status === "paused" && journey.paused_reason ? <Banner tone="warn">Paused: {journey.paused_reason}</Banner> : null}
        {journey.status === "active" && canEdit ? <Banner tone="neutral">This journey is on, so its emails and settings are locked. Pause it to make changes; turning it back on needs a new approval.</Banner> : null}

        <Section title="Emails" description="Each email is shown as a sample person, Sam, will get it.">
          <ol className="flex flex-col gap-3">
            {model.steps.map((step, i) => {
              const row = steps[i]!;
              const p = preview(step, { business: model.business, address: model.postalAddress, link: journey.link_url, appUrl });
              return (
                <li key={step.id} className="rounded-card border border-line bg-surface p-4">
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <h3 className="text-section-title">
                      Email {i + 1}{" "}
                      <span className="text-ui font-normal text-fg-2">
                        {waitLabel(step.waitHours)}
                        {conditionLabel[row.condition] ? `, ${conditionLabel[row.condition]}` : ""}
                      </span>
                    </h3>
                    {!locked ? (
                      <form action={deleteStep}>
                        <input type="hidden" name="slug" value={slug} />
                        <input type="hidden" name="step_id" value={step.id} />
                        <SubmitButton variant="ghost" size="sm" aria-label={`Delete email ${i + 1}`} icon={<IconX />} />
                      </form>
                    ) : null}
                  </div>
                  <div className="grid gap-4 lg:grid-cols-2">
                    <StepForm slug={slug} locked={locked} step={{ id: row.id, subject: row.subject, body: row.body, wait_hours: row.wait_hours, condition: row.condition }} />
                    <div className="flex min-w-0 flex-col gap-1.5">
                      {p.ok ? (
                        <>
                          <p className="truncate text-ui">
                            <span className="text-fg-2">Subject:</span> {p.subject}
                          </p>
                          {/* Emails arrive on white, so the preview stays white in both themes. */}
                          <iframe title={`Preview of email ${i + 1}`} sandbox="" srcDoc={p.html} className="h-80 w-full rounded-chip border border-line bg-white" />
                        </>
                      ) : (
                        <p className="rounded-chip bg-surface-2 px-3 py-2 text-ui text-fg-2">{p.error}</p>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
          {!locked ? (
            <form action={addStep}>
              <input type="hidden" name="slug" value={slug} />
              <input type="hidden" name="id" value={id} />
              <SubmitButton variant="secondary" size="sm" icon={<IconPlus />}>
                Add an email
              </SubmitButton>
            </form>
          ) : null}
        </Section>

        <SenderDetailsPrompt slug={slug} workspaceId={ws.id} businessName={ws.name} canEdit={canEdit} />

        <Section card title="Add people" description="Pick who gets this journey. Only people who can be emailed are added.">
          <form className="flex flex-wrap items-center gap-2" action={base}>
            <div className="relative w-full sm:w-60">
              <IconSearch aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-fg-3" />
              <input name="q" defaultValue={filter.q} placeholder="Search name or email" className={`${inputClass} w-full pl-8`} aria-label="Search people" />
            </div>
            <Select name="consent" defaultValue={filter.consent} autoSubmit className="w-48 max-w-full" aria-label="Permission" options={CONSENT} />
            <Select name="kind" defaultValue={filter.kind} autoSubmit className="w-52 max-w-full" aria-label="Type" options={KIND} />
          </form>
          {filter.q || filter.consent || filter.kind ? (
            <div className="flex flex-wrap gap-1.5">
              {filter.q ? <FilterTag clearHref={hrefWith(base, filter, { q: "" })} label={`Clear search ${filter.q}`}>&ldquo;{filter.q}&rdquo;</FilterTag> : null}
              {filter.consent ? <FilterTag clearHref={hrefWith(base, filter, { consent: "" })} label="Clear permission filter">{CONSENT.find((c) => c.value === filter.consent)?.label ?? filter.consent}</FilterTag> : null}
              {filter.kind ? <FilterTag clearHref={hrefWith(base, filter, { kind: "" })} label="Clear type filter">{KIND.find((k) => k.value === filter.kind)?.label ?? filter.kind}</FilterTag> : null}
            </div>
          ) : null}
          <Suspense fallback={<AudienceSkeleton />}>
            <Audience slug={slug} workspaceId={ws.id} journeyId={id} channel={journey.channel} filter={filter} canEdit={canEdit} />
          </Suspense>
        </Section>

        <Section title="In this journey">
          <DataTable
            caption="People in this journey"
            columns={enrollmentColumns}
            rows={enrollments}
            rowKey={(e) => e.id}
            count={enrollments.length ? (enrollments.length >= 100 ? "The 100 newest people" : plural(enrollments.length, "person", "people")) : undefined}
            actions={
              canEdit
                ? (e) =>
                    e.state === "active" ? (
                      <form action={stopEnrollment}>
                        <input type="hidden" name="slug" value={slug} />
                        <input type="hidden" name="enrollment_id" value={e.id} />
                        <SubmitButton variant="ghost" size="sm">
                          Remove
                        </SubmitButton>
                      </form>
                    ) : null
                : undefined
            }
            empty={<EmptyState icon={<IconUsers />} title="No one in this journey yet" body="Add the people who can be emailed from the list above." />}
          />
        </Section>

        <Section title="Messages" description="Every email, and whether it was sent, skipped or failed.">
          <DataTable
            caption="Messages"
            columns={receiptColumns}
            rows={receipts}
            rowKey={(r) => r.id}
            count={receipts.length >= 25 ? "The 25 newest messages" : undefined}
            empty={<p className="px-4 py-8 text-center text-ui text-fg-2">No messages yet.</p>}
          />
        </Section>

        <Section card title="Settings" description="Who it's from, where replies go, and when it stays quiet.">
          <SettingsForm
            timeZones={timeZoneOptions()}
            slug={slug}
            id={id}
            locked={locked}
            values={{
              name: journey.name,
              quiet_start: journey.quiet_start,
              quiet_end: journey.quiet_end,
              timezone: journey.timezone,
              from_name: journey.from_name,
              reply_to: journey.reply_to,
              postal_address: journey.postal_address,
              link_url: journey.link_url,
            }}
          />
        </Section>

        {canEdit && journey.status !== "active" ? (
          <form action={deleteJourney} className="self-start">
            <input type="hidden" name="slug" value={slug} />
            <input type="hidden" name="id" value={id} />
            <SubmitButton variant="danger" size="sm">
              Delete journey
            </SubmitButton>
          </form>
        ) : null}
      </PageBody>
    </>
  );
}

function hrefWith(base: string, f: Filter, change: Partial<Filter>) {
  const next = { ...f, ...change };
  const qs = new URLSearchParams(Object.entries(next).filter(([, v]) => v) as [string, string][]).toString();
  return qs ? `${base}?${qs}` : base;
}

/**
 * Who the filter reaches, counted in the database (journey_audience_count):
 * the same rules as enrolling, with no download of every contact and every
 * suppression. Streams in after the rest of the page.
 */
async function Audience({ slug, workspaceId, journeyId, channel, filter, canEdit }: { slug: string; workspaceId: string; journeyId: string; channel: string; filter: Filter; canEdit: boolean }) {
  if (channel !== "email") return <p className="text-ui text-fg-2">Only email journeys can take people from this list.</p>;
  const supabase = await createClient();
  const res = await supabase.rpc("journey_audience_count", { ws: workspaceId, spec: audienceJson({ sources: ["all"], q: filter.q, consent: filter.consent, kind: filter.kind }), j: journeyId });
  const reach = audienceCountOf(must(res, "who this journey can reach", null));
  return (
    <div className="flex flex-col gap-3">
      <p className="text-ui">
        <span className="tnum font-medium">{reach.matched.toLocaleString("en-GB")}</span> {reach.matched === 1 ? "person matches" : "people match"}.{" "}
        <span className="tnum font-medium text-sage">{reach.eligible.toLocaleString("en-GB")}</span> can be emailed
        {reach.already ? (
          <>
            , <span className="tnum">{reach.already.toLocaleString("en-GB")}</span> already in this journey
          </>
        ) : null}
        .
      </p>
      {reach.blocked.length ? (
        <ul className="flex flex-col gap-1 rounded-chip bg-surface-2 px-3 py-2 text-meta text-fg-2">
          {reach.blocked.map((b) => (
            <li key={b.reason}>
              <span className="tnum font-medium text-fg">{b.count.toLocaleString("en-GB")}</span> can&apos;t be emailed: {b.reason}
            </li>
          ))}
        </ul>
      ) : null}
      {canEdit ? <EnrollForm slug={slug} id={journeyId} filter={filter} eligible={reach.eligible} /> : null}
    </div>
  );
}

function AudienceSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-busy="true" aria-label="Counting who this journey can reach">
      <Skeleton className="h-4 w-80 max-w-full" />
      <Skeleton className="h-8 w-44 rounded-control" />
    </div>
  );
}
