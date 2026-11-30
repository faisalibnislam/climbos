import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { addStep, deleteJourney, deleteStep, pauseJourney, stopEnrollment } from "@/app/journey-actions";
import { Button, Card, EmptyState, Eyebrow, inputClass, Pill, Select } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { IconPlus, IconUsers, IconX } from "@/components/icons";
import { senderDefaults } from "@/lib/business-profile";
import { SenderDetailsPrompt } from "@/components/sender-details-prompt";
import { formatDateTime } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { selectAll } from "@/lib/supabase/paginate";
import { workspaceBySlug } from "@/lib/workspaces";
import {
  audience,
  filterPeople,
  journeyFromRows,
  preview,
  waitLabel,
  type ContactRow,
  type JourneyRow,
  type StepRow,
} from "@/lib/journeys";
import { PageHeader, PageSkeleton } from "../../page-header";
import { ActivateForm, EnrollForm, SettingsForm, StepForm } from "./forms";
import { journeySendingOn, SENDING_RULE, SendingStatus } from "../sending-status";

export const metadata: Metadata = { title: "Journey" };

type Params = Promise<{ slug: string; id: string }>;
type Search = Promise<Record<string, string | string[] | undefined>>;

export default function JourneyPage({ params, searchParams }: { params: Params; searchParams: Search }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <JourneyContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

const statusTone = { draft: "neutral", active: "good", paused: "warn" } as const;
const statusLabel = { draft: "Draft", active: "On", paused: "Paused" } as const;
const receiptTone = { queued: "info", sent: "good", skipped: "neutral", failed: "bad", bounced: "bad", complained: "bad" } as const;
const receiptLabel: Record<string, string> = { queued: "Waiting to send", sent: "Sent", skipped: "Skipped", failed: "Failed", bounced: "Bounced", complained: "Marked as spam" };
const enrollmentLabel: Record<string, string> = { active: "In progress", completed: "Finished", stopped: "Removed", unsubscribed: "Unsubscribed", failed: "Failed" };
const enrollmentTone = { active: "good", completed: "neutral", stopped: "warn", unsubscribed: "neutral", failed: "bad" } as const;
const conditionLabel: Record<string, string> = { always: "", not_purchased: "if they haven't bought", not_opened: "if they didn't open the last one" };
const when = (iso: string | null) => formatDateTime(iso);
const one = (v: string | string[] | undefined, max = 100) => (Array.isArray(v) ? v[0] : v ?? "").trim().slice(0, max);

async function JourneyContent({ params, searchParams }: { params: Params; searchParams: Search }) {
  const { slug, id } = await params;
  const sp = await searchParams;
  const ws = await workspaceBySlug(slug);
  if (!ws || !/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const supabase = await createClient();
  const { data: j } = await supabase.from("journeys").select("*").eq("id", id).eq("workspace_id", ws.id).maybeSingle();
  if (!j) notFound();
  const journey = j as JourneyRow;

  const filter = { q: one(sp.q), consent: one(sp.consent, 30), kind: one(sp.kind, 20) };
  // Everyone the filter matches, past the API's 1,000-row cap. Each contact carries
  // its enrollment in this journey (if any), so nobody downloads the enrollment list to count.
  const contactPage = (from: number, to: number) => {
    let q = supabase
      .from("contacts")
      .select("id, full_name, email, phone, consent, kind, unsubscribed_at, marketing_channels, companies(country), journey_enrollments(journey_id)")
      .eq("workspace_id", ws.id)
      .eq("journey_enrollments.journey_id", id);
    if (filter.consent) q = q.eq("consent", filter.consent);
    if (filter.kind) q = q.eq("kind", filter.kind);
    const term = filter.q.replace(/[,()*%\\:"']/g, " ").trim().slice(0, 80);
    if (term) q = q.or(`full_name.ilike.*${term}*,email.ilike.*${term}*`);
    return q.order("id").range(from, to);
  };
  const [{ data: stepRows }, contacts, sup, { data: enrollments }, { count: activeCount }, { data: receipts }, { data: approval }] = await Promise.all([
    supabase.from("journey_steps").select("id, position, wait_hours, subject, body, condition").eq("journey_id", id).order("position").order("created_at"),
    selectAll(contactPage),
    selectAll((from, to) => supabase.from("suppressions").select("value").eq("workspace_id", ws.id).order("value").range(from, to)),
    supabase
      .from("journey_enrollments")
      .select("id, contact_id, state, state_reason, next_send_at, started_at, contacts(full_name, email)")
      .eq("journey_id", id)
      .order("created_at", { ascending: false })
      .limit(100),
    supabase.from("journey_enrollments").select("id", { count: "exact", head: true }).eq("journey_id", id).eq("state", "active"),
    supabase
      .from("message_receipts")
      .select("id, to_address, subject, status, reason, created_at, sent_at")
      .eq("journey_id", id)
      .order("created_at", { ascending: false })
      .limit(25),
    journey.activation_approval_id
      ? supabase.from("approvals").select("id, status").eq("id", journey.activation_approval_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  const steps = (stepRows ?? []) as StepRow[];
  const profile = await senderDefaults(supabase, ws.id);
  const model = journeyFromRows(journey, steps, ws.name, profile);
  const canEdit = ws.role !== "viewer";
  const locked = !canEdit || journey.status === "active";
  const waiting = approval?.status === "pending";
  const appUrl = process.env.APP_URL || "https://climbos.app";
  const sendingOn = journeySendingOn();

  const all = contacts as unknown as (ContactRow & { journey_enrollments: { journey_id: string }[] | null })[];
  const people = filterPeople(all, filter);
  const enrolledIds = new Set(all.filter((c) => c.journey_enrollments?.length).map((c) => c.id));
  const reach = audience(people, journey.channel, new Set(sup.map((r) => r.value)), enrolledIds);

  return (
    <>
      <PageHeader
        title={journey.name}
        subtitle={`${steps.length} ${steps.length === 1 ? "step" : "steps"} by email · ${activeCount ?? 0} people active`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Pill tone={statusTone[journey.status]}>{statusLabel[journey.status]}</Pill>
            {waiting ? <Link href={`/app/${slug}/approvals`}><Pill tone="info">Waiting for approval</Pill></Link> : null}
            {canEdit && journey.status === "active" ? (
              <form action={pauseJourney}>
                <input type="hidden" name="slug" value={slug} />
                <input type="hidden" name="id" value={id} />
                <SubmitButton variant="secondary" size="sm">Pause</SubmitButton>
              </form>
            ) : null}
            {canEdit && journey.status !== "active" && !waiting ? (
              <ActivateForm slug={slug} id={id} label={journey.status === "paused" ? "Ask to turn back on" : "Ask to turn on"} />
            ) : null}
          </div>
        }
      />
      <div className="flex flex-col gap-4 p-6">
        <Link href={`/app/${slug}/journeys`} className="w-fit text-xs text-fg-3 hover:text-fg">← All journeys</Link>
        <SenderDetailsPrompt slug={slug} workspaceId={ws.id} businessName={ws.name} canEdit={canEdit} />

        <SendingStatus on={sendingOn} />
        {journey.status === "paused" && journey.paused_reason ? (
          <p className="rounded-md bg-amber-soft px-3 py-2 text-[13px] text-amber">Paused: {journey.paused_reason}</p>
        ) : null}
        {journey.status === "active" && canEdit ? (
          <p className="rounded-md bg-hover px-3 py-2 text-[13px] text-fg-2">This journey is on, so its settings and steps are locked. Pause it to make changes; turning it back on needs a new approval.</p>
        ) : null}

        <Card className="p-4">
          <Eyebrow>Settings</Eyebrow>
          <div className="mt-3">
            <SettingsForm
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
          </div>
        </Card>

        <section className="flex flex-col gap-3">
          <h2 className="text-[15px]">Steps</h2>
          {model.steps.map((step, i) => {
            const row = steps[i];
            const p = preview(step, { business: model.business, address: model.postalAddress, link: journey.link_url, appUrl });
            return (
              <Card key={step.id} className="p-4">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <p className="text-[13px] font-medium">
                    Email {i + 1} <span className="font-normal text-fg-2">· {waitLabel(step.waitHours)}{conditionLabel[row.condition] ? `, ${conditionLabel[row.condition]}` : ""}</span>
                  </p>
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
                    <p className="text-xs text-fg-2">Preview for a sample contact, Sam</p>
                    {p.ok ? (
                      <>
                        <p className="truncate text-[13px]"><span className="text-fg-2">Subject:</span> {p.subject}</p>
                        <iframe
                          title={`Preview of email ${i + 1}`}
                          sandbox=""
                          srcDoc={p.html}
                          className="h-80 w-full rounded-md border border-line bg-white"
                        />
                      </>
                    ) : (
                      <p className="rounded-md bg-hover px-3 py-2 text-[13px] text-fg-2">{p.error}</p>
                    )}
                  </div>
                </div>
              </Card>
            );
          })}
          {!locked ? (
            <form action={addStep}>
              <input type="hidden" name="slug" value={slug} />
              <input type="hidden" name="id" value={id} />
              <SubmitButton variant="secondary" size="sm" icon={<IconPlus />}>Add an email</SubmitButton>
            </form>
          ) : null}
        </section>

        <Card className="p-4">
          <Eyebrow>People</Eyebrow>
          <form className="mt-3 flex flex-wrap items-end gap-2" action={`/app/${slug}/journeys/${id}`}>
            <input name="q" defaultValue={filter.q} placeholder="Search name or email" className={`${inputClass} max-w-56`} aria-label="Search people" />
            <Select
              name="consent"
              defaultValue={filter.consent}
              className="w-48 max-w-full"
              aria-label="Permission"
              options={[
                { value: "", label: "Any permission" },
                { value: "opted_in", label: "Opted in" },
                { value: "customer", label: "Customer" },
                { value: "legitimate_interest", label: "Business interest" },
                { value: "none", label: "No consent yet" },
              ]}
            />
            <Select
              name="kind"
              defaultValue={filter.kind}
              className="w-40 max-w-full"
              aria-label="Type"
              options={[
                { value: "", label: "Businesses and consumers" },
                { value: "business", label: "Businesses" },
                { value: "consumer", label: "Consumers" },
              ]}
            />
            <Button type="submit" variant="secondary">Filter</Button>
          </form>
          <div className="mt-3 flex flex-col gap-2 text-[13px]">
            <p>
              <span className="tnum font-medium">{people.length}</span> {people.length === 1 ? "person matches" : "people match"}:{" "}
              <span className="tnum font-medium text-sage">{reach.eligible.length}</span> can be emailed
              {reach.enrolled ? <>, <span className="tnum">{reach.enrolled}</span> already in this journey</> : null}.
            </p>
            {reach.blocked.length ? (
              <ul className="flex flex-col gap-1 text-fg-2">
                {reach.blocked.map((b) => (
                  <li key={b.reason}><span className="tnum font-medium text-fg">{b.count}</span> blocked: {b.reason}</li>
                ))}
              </ul>
            ) : null}
            {canEdit ? <EnrollForm slug={slug} id={id} filter={filter} eligible={reach.eligible.length} /> : null}
          </div>
        </Card>

        {enrollments?.length ? (
          <Card className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-[13px]">
              <thead>
                <tr className="border-b border-line text-left text-xs text-fg-3">
                  <th className="px-4 py-2 font-medium">Person</th>
                  <th className="px-4 py-2 font-medium">State</th>
                  <th className="px-4 py-2 font-medium">Next message</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody>
                {enrollments.slice(0, 100).map((e) => {
                  const c = e.contacts as unknown as { full_name: string | null; email: string | null } | null;
                  return (
                    <tr key={e.id} className="group border-b border-line last:border-0 hover:bg-hover">
                      <td className="px-4 py-2.5"><p className="font-medium">{c?.full_name ?? "–"}</p><p className="font-mono text-xs text-fg-2">{c?.email}</p></td>
                      <td className="px-4 py-2.5">
                        <Pill tone={enrollmentTone[e.state as keyof typeof enrollmentTone] ?? "neutral"}>{enrollmentLabel[e.state] ?? e.state}</Pill>
                        {e.state_reason ? <p className="mt-0.5 text-xs text-fg-2">{e.state_reason}</p> : null}
                      </td>
                      <td className="px-4 py-2.5 text-fg-2">{e.state === "active" ? when(e.next_send_at) : "–"}</td>
                      <td className="px-4 py-2.5 text-right">
                        {canEdit && e.state === "active" ? (
                          <form action={stopEnrollment}>
                            <input type="hidden" name="slug" value={slug} />
                            <input type="hidden" name="enrollment_id" value={e.id} />
                            <SubmitButton variant="ghost" size="sm" className="opacity-0 group-hover:opacity-100">Remove</SubmitButton>
                          </form>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card>
        ) : (
          <EmptyState icon={<IconUsers />} title="No one in this journey yet" body={`Filter your people above and add the ones who can be emailed. ${SENDING_RULE}`} />
        )}

        <section className="flex flex-col gap-2">
          <h2 className="text-[15px]">Messages</h2>
          {receipts?.length ? (
            <Card className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-[13px]">
                <thead>
                  <tr className="border-b border-line text-left text-xs text-fg-3">
                    <th className="px-4 py-2 font-medium">To</th>
                    <th className="px-4 py-2 font-medium">Subject</th>
                    <th className="px-4 py-2 font-medium">Status</th>
                    <th className="px-4 py-2 font-medium">When</th>
                  </tr>
                </thead>
                <tbody>
                  {receipts.map((r) => (
                    <tr key={r.id} className="border-b border-line last:border-0 hover:bg-hover">
                      <td className="px-4 py-2.5 font-mono text-xs">{r.to_address}</td>
                      <td className="px-4 py-2.5">{r.subject ?? "–"}</td>
                      <td className="px-4 py-2.5">
                        <Pill tone={receiptTone[r.status as keyof typeof receiptTone] ?? "neutral"}>{receiptLabel[r.status] ?? r.status}</Pill>
                        {r.reason ? <p className="mt-0.5 text-xs text-fg-2">{r.reason}</p> : null}
                      </td>
                      <td className="px-4 py-2.5 text-fg-2">{when(r.sent_at ?? r.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          ) : (
            <p className="text-[13px] text-fg-2">No messages yet. Every email is listed here, with whether it was sent, skipped or failed.</p>
          )}
        </section>

        {canEdit && journey.status !== "active" ? (
          <form action={deleteJourney} className="self-start">
            <input type="hidden" name="slug" value={slug} />
            <input type="hidden" name="id" value={id} />
            <SubmitButton variant="danger" size="sm">Delete journey</SubmitButton>
          </form>
        ) : null}
      </div>
    </>
  );
}
