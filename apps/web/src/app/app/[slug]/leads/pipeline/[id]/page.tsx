import type { Metadata } from "next";
import { RecordMarks } from "@/components/leads/lead-marks";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { DetailsList, PageBody, PageHeader, Pill, Section } from "@/components/ui";
import { must, mustRows } from "@/lib/must";
import { createClient, currentUser } from "@/lib/supabase/server";
import { InteractionLine, RecordLogMenu } from "@/components/leads/log-interaction";
import { TaskItem, TasksCard } from "@/components/leads/tasks";
import { TASK_COLUMNS, toInteraction, type TaskRow } from "@/lib/tasks";
import { personName, type Person } from "@/lib/user-settings";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../../page-header";
import { lostReasonLabel, money, stageName } from "../stages";
import { loadStages } from "../stages-data";
import { DealNoteForm } from "./note-form";
import { DealProbability, DeleteDealButton, EditDealForm, StagePicker, type DealValues } from "./deal-forms";
import { currencySymbol } from "../../currency";
import { formatDate, formatDateTime } from "@/lib/format";
import { loadDealConversation } from "@/lib/deal-history";
import type { ActivityRow } from "@/lib/person-history";
import { EmailLine } from "../../contacts/[id]/person-timeline";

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
  const [dealRes, timelineRes, companiesRes, peopleRes, tasksRes, membersRes, me] = await Promise.all([
    supabase
      .from("deals")
      // "*" picks up the close date and next step once those columns exist.
      .select("*, companies(id, name, domain, city), contacts(id, full_name, email, role, company_id)")
      .eq("workspace_id", ws.id)
      .eq("id", id)
      .maybeSingle(),
    supabase.from("activities").select("id, kind, title, details, actor_id, created_at, edited_at").eq("workspace_id", ws.id).eq("deal_id", id).order("created_at", { ascending: false }).limit(50),
    // The edit form's pickers: viewers can't edit, so they don't download them (A4).
    canEdit ? supabase.from("companies").select("id, name").eq("workspace_id", ws.id).is("removed_at", null).order("name").limit(500) : none,
    canEdit ? supabase.from("contacts").select("id, full_name, email, company_id").eq("workspace_id", ws.id).order("full_name").limit(1000) : none,
    supabase.from("tasks").select(TASK_COLUMNS).eq("workspace_id", ws.id).eq("deal_id", id).order("created_at", { ascending: false }).limit(50),
    supabase.rpc("workspace_member_profiles", { ws: ws.id }),
    currentUser(),
  ]);
  const stages = await loadStages(supabase, ws.id);
  const stageLabel = (key: string) => stageName(stages, key);
  const tasks = mustRows(tasksRes as unknown as { data: TaskRow[] | null; error: null }, "the deal's tasks") as TaskRow[];
  const team = new Map(((membersRes.data ?? []) as (Person & { id: string })[]).map((m) => [m.id, personName(m)]));
  const members = [...team].map(([mid, name]) => ({ id: mid, name }));
  const isAdmin = ws.role === "owner";
  const meId = me?.id ?? null;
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
  // Who could have been on a call or at a meeting: the deal's person and the people at its company.
  const attendeeOptions = personOptions.filter((p) => p.id === contact?.id || (!!company && p.company_id === company.id)).map((p) => ({ id: p.id, name: p.name }));
  const attendeeNames = Object.fromEntries(attendeeOptions.map((p) => [p.id, p.name]));
  const taskIds = new Set(tasks.map((t) => t.id));
  // The emails, replies, calls and notes with the deal's person and the people at its company (G30).
  const talk = await loadDealConversation(supabase, ws.id, { contactId: contact?.id ?? null, companyId: company?.id ?? null }, new Set(timeline.map((a) => a.id as number)));
  type Entry = { key: string; at: string; a: ActivityRow | null; t: TaskRow | null; e: (typeof talk.emails)[number] | null };
  const merged: Entry[] = [
    ...[...timeline, ...talk.activities]
      .filter((a) => !(a.kind === "task" && taskIds.has(((a.details ?? {}) as { task_id?: string }).task_id ?? "")))
      .map((a) => ({ key: `a${a.id}`, at: a.created_at as string, a, t: null, e: null })),
    ...tasks.map((t) => ({ key: `t${t.id}`, at: t.status === "done" && t.done_at ? t.done_at : t.created_at, a: null, t, e: null })),
    ...talk.emails.map((e) => ({ key: e.key, at: e.at, a: null, t: null, e })),
  ].sort((x, y) => y.at.localeCompare(x.at));

  return (
    <>
      <PageHeader
        breadcrumb={[
          { label: "Leads", href: base },
          { label: "Pipeline", href: `${base}/pipeline` },
        ]}
        title={d.title}
        tags={<Pill tone={stageTone(d.stage)}>{stageLabel(d.stage)}</Pill>}
        actions={
          canEdit ? (
            <>
              <RecordLogMenu slug={slug} people={attendeeOptions} preselect={contact ? [contact.id] : []} where={{ dealId: d.id }} members={members} me={meId} taskLinks={{ dealId: d.id }} linkLabel={d.title} />
              <DeleteDealButton slug={slug} id={d.id} title={d.title} />
            </>
          ) : null
        }
      />
      <PageBody>
        <RecordMarks ctx={{ slug, me: meId, members, tags: [] }} kind="deal" id={d.id} name={d.title} owner={(d.assignee as string | null | undefined) ?? null} canEdit={canEdit} />
        <div className="grid gap-section lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="flex min-w-0 flex-col gap-section">
            {canEdit ? (
              <Section title="Stage">
                <StagePicker slug={slug} id={d.id} stage={d.stage} title={d.title} stages={stages} />
                {d.stage !== "won" && d.stage !== "lost" && Object.hasOwn(d, "probability") ? (
                  <DealProbability
                    slug={slug}
                    id={d.id}
                    probability={(d.probability as number | null | undefined) ?? null}
                    stageName={stageLabel(d.stage)}
                    stageProbability={stages.find((s) => s.key === d.stage)?.probability ?? 0}
                  />
                ) : null}
              </Section>
            ) : null}
            <Section title="Activity" card flush>
              {canEdit ? <DealNoteForm slug={slug} id={d.id} /> : null}
              <ul>
                {merged.map(({ key, a, t, e }) => {
                  if (e)
                    return (
                      <li key={key} className="flex flex-col gap-0.5 border-t border-line px-4 py-2.5 text-ui">
                        <EmailLine entry={e} slug={slug} />
                      </li>
                    );
                  if (t) return <TaskItem key={key} slug={slug} task={t} members={members} me={meId} isAdmin={isAdmin} canEdit={canEdit} showLinks={false} />;
                  if (!a) return null;
                  const logged = toInteraction(a as Parameters<typeof toInteraction>[0]);
                  if (logged)
                    return (
                      <li key={key} className="flex flex-col gap-0.5 border-t border-line px-4 py-2.5 text-ui">
                        <InteractionLine
                          slug={slug}
                          item={logged}
                          whoName={logged.who ? (team.get(logged.who) ?? "Someone on the team") : "climbOS"}
                          names={attendeeNames}
                          canChange={canEdit && (isAdmin || (!!meId && logged.who === meId))}
                          people={attendeeOptions}
                          members={members}
                          me={meId}
                        />
                      </li>
                    );
                  return (
                    <li key={key} className="flex items-start gap-3 border-t border-line px-4 py-2.5 text-ui">
                      <span className={`mt-1.5 size-1.5 shrink-0 rounded-full ${a.kind === "note" ? "bg-sage" : "bg-leaf"}`} />
                      <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{a.kind === "deal.stage" ? `Moved to ${stageLabel(String(a.title).replace(/^Moved to /, ""))}` : a.title}</span>
                      <span className="shrink-0 text-meta text-fg-2">{when(a.created_at)}</span>
                    </li>
                  );
                })}
                {!merged.length ? <li className="border-t border-line px-4 py-6 text-center text-ui text-fg-2">Nothing yet. Stage moves, emails, replies, calls, meetings, notes and tasks show here.</li> : null}
              </ul>
            </Section>
          </div>

          <div className="flex min-w-0 flex-col gap-section">
            <Section title="Tasks" card flush>
              <TasksCard slug={slug} tasks={tasks} members={members} me={meId} isAdmin={isAdmin} canEdit={canEdit} links={{ dealId: d.id }} linkLabel={d.title} />
            </Section>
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
                  ...(d.stage !== "won" && d.stage !== "lost"
                    ? [{ label: "Chance of winning", value: <span className="tnum">{(d.probability as number | null) ?? stages.find((s) => s.key === d.stage)?.probability ?? 0}%</span> }]
                    : []),
                  ...(d.stage === "lost" ? [{ label: "Lost because", value: [lostReasonLabel(d.lost_reason as string | null), d.lost_note as string | null].filter(Boolean).join(": ") }] : []),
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
