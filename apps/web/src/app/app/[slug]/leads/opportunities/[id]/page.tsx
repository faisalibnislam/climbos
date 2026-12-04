import { WhyLine } from "@/components/why-line";
import { CopyValue } from "@/components/ui/copy-value";
import { whyForCompanies } from "@/lib/why-suggested";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { notFound } from "next/navigation";
import { DetailsList, PageBody, PageHeader, Pill, Section } from "@/components/ui";
import { formatDate, formatDateTime } from "@/lib/format";
import { CATEGORY_LABEL, NOT_AVAILABLE, isCategory, parseDetails, type Label } from "@/lib/intel";
import { KIND_LABEL, isSignalKind } from "@/lib/intent";
import { must, mustRows } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../../page-header";
import { ConfidenceBadge, LabelPill, StatusPill } from "../../intel/badges";
import { GENERATED_LABEL } from "../filters";
import { AssigneeControl, NotesField, OutreachTaskForm, StatusControl, TaskDone } from "./controls";

export const metadata: Metadata = { title: "Opportunity" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default function OpportunityPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} rows={4} />}>
      <OpportunityContent params={params} />
    </Suspense>
  );
}

type Signal = { id: string; kind: string; category: string; title: string; reason: string | null; verification: string; source_url: string | null; event_at: string | null; detected_at: string; status: string };
type Member = { id: string; full_name: string | null; email: string | null };
type History = { id: number; action: string; old_value: string | null; new_value: string | null; actor: string | null; at: string };
type Task = { id: string; title: string; status: string; contact_id: string | null; assignee: string | null; created_at: string; due_at: string | null };

function Statement({ label, text, children }: { label: Label; text: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-start gap-2">
        <LabelPill label={label} />
        <p className="min-w-0 flex-1 text-ui">{text}</p>
      </div>
      {children}
    </div>
  );
}

async function OpportunityContent({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  if (!UUID.test(id)) notFound();
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const o = must(await supabase.from("opportunities").select("*").eq("id", id).eq("workspace_id", ws.id).maybeSingle(), "the opportunity");
  if (!o) notFound();
  const evidenceIds = (o.evidence_ids as string[]) ?? [];
  const topicIds = (o.topic_ids as string[]) ?? [];
  const [companyRes, offerRes, signalsRes, topicsRes, peopleRes, tasksRes, historyRes, membersRes] = await Promise.all([
    supabase.from("companies").select("id, name, category, city").eq("id", o.company_id).eq("workspace_id", ws.id).maybeSingle(),
    o.offer_id ? supabase.from("workspace_offers").select("id, name, problems").eq("id", o.offer_id).maybeSingle() : Promise.resolve({ data: null, error: null }),
    supabase.from("company_signals").select("id, kind, category, title, reason, verification, source_url, event_at, detected_at, status").eq("workspace_id", ws.id).in("id", evidenceIds.length ? evidenceIds : [id]),
    topicIds.length ? supabase.from("intent_topics").select("id, name").in("id", topicIds) : Promise.resolve({ data: [], error: null }),
    supabase.from("contacts").select("id, full_name, role, email").eq("company_id", o.company_id).eq("workspace_id", ws.id).order("created_at"),
    supabase.from("tasks").select("id, title, status, contact_id, assignee, created_at, due_at").eq("opportunity_id", id).order("created_at", { ascending: false }).limit(20),
    supabase.from("opportunity_history").select("id, action, old_value, new_value, actor, at").eq("opportunity_id", id).order("at", { ascending: false }).limit(50),
    supabase.rpc("workspace_member_profiles", { ws: ws.id }),
  ]);
  const company = must(companyRes, "the company") as { id: string; name: string; category: string | null; city: string | null } | null;
  if (!company) notFound();
  const offer = must(offerRes as { data: { id: string; name: string; problems: string[] } | null; error: null }, "the offer");
  const signals = mustRows(signalsRes, "the evidence") as Signal[];
  const topics = mustRows(topicsRes as { data: { id: string; name: string }[] | null; error: null }, "the topics");
  const people = mustRows(peopleRes, "the company's people") as { id: string; full_name: string | null; role: string | null; email: string | null }[];
  const tasks = mustRows(tasksRes, "the tasks") as Task[];
  const history = mustRows(historyRes, "the history") as History[];
  const members = (mustRows(membersRes as { data: Member[] | null; error: null }, "your team") as Member[]).map((m) => ({ id: m.id, name: m.full_name || m.email || "Someone on the team" }));
  const memberName = new Map(members.map((m) => [m.id, m.name]));
  const personName = new Map(people.map((p) => [p.id, p.full_name || p.email || "Unnamed"]));
  const d = parseDetails(o.details);
  const byId = new Map(signals.map((s) => [s.id, s]));
  const base = `/app/${slug}/leads`;
  const companyHref = `${base}/companies/${company.id}`;
  const canEdit = ws.role !== "viewer";
  const evidenceHref = (s: Signal) => (s.source_url && /^https?:\/\//i.test(s.source_url) ? s.source_url : `${companyHref}?tab=signals#signal-${s.id}`);
  const dm = d?.decision_maker ?? null;
  const dmContact = dm ? people.find((p) => p.id === dm.contactId) : (o.contact_id ? people.find((p) => p.id === o.contact_id) : undefined);

  /** The signals a statement cites, each with its confidence badge (one click to the evidence). */
  const cites = (ids: string[]) => {
    const list = ids.map((x) => byId.get(x)).filter((s): s is Signal => !!s);
    if (!list.length) return null;
    return (
      <ul className="flex flex-col gap-1 pl-1">
        {list.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center gap-2 text-meta text-fg-2">
            <ConfidenceBadge verification={s.verification} at={s.event_at ?? s.detected_at} href={evidenceHref(s)} />
            <span className="min-w-0 flex-1 truncate">{s.reason ?? s.title}</span>
            <span className="tnum">{formatDate(s.event_at ?? s.detected_at)}</span>
            {s.status !== "active" ? <Pill>No longer active</Pill> : null}
          </li>
        ))}
      </ul>
    );
  };

  const historyText = (h: History): string => {
    switch (h.action) {
      case "created":
        return `Found: ${h.new_value ?? ""}`;
      case "status":
        return `Status ${h.old_value ?? "–"} → ${h.new_value ?? "–"}`;
      case "assignee":
        return h.new_value ? `Assigned to ${memberName.get(h.new_value) ?? "someone"}` : "Unassigned";
      case "notes":
        return "Notes changed";
      case "evidence":
        return `Evidence changed: ${h.old_value ?? "?"} → ${h.new_value ?? "?"} signals`;
      case "explained":
        return h.new_value === "ai" ? "Explained by AI" : "Explanation updated";
      case "task":
        return `Outreach task: ${h.new_value ?? ""}`;
      case "score":
        return `Score ${h.old_value ?? "–"} → ${h.new_value ?? "–"}`;
      default:
        return h.action;
    }
  };

  const openTasks = tasks.filter((t) => t.status === "open");
  const doneTasks = tasks.filter((t) => t.status !== "open");
  const why = (await whyForCompanies(supabase, ws.id, [company.id])).get(company.id) ?? null;

  return (
    <>
      <PageHeader
        breadcrumb={[
          { label: "Leads", href: base },
          { label: "Opportunities", href: `${base}/opportunities` },
        ]}
        title={o.problem}
        description={`At ${company.name}${offer ? `, for ${offer.name}` : ""}`}
        tags={
          <>
            <StatusPill status={o.status} />
            {o.score !== null ? (
              <Pill tone="info">
                <span className="tnum">Score {o.score}</span>
              </Pill>
            ) : null}
            <Pill>{GENERATED_LABEL[o.generated_by] ?? o.generated_by}</Pill>
          </>
        }
      />
      <PageBody>
        <div className="grid gap-section lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="flex min-w-0 flex-col gap-section">
            {why ? (
              <Section title="Why suggested" card>
                <WhyLine text={why} className="whitespace-normal" />
              </Section>
            ) : null}
            <Section title="Problem" card>
              {d ? (
                <Statement label={d.problem.label} text={d.problem.text}>
                  {cites(d.problem.evidence_ids)}
                </Statement>
              ) : (
                <p className="text-ui">{o.problem}</p>
              )}
            </Section>

            <Section title="Evidence" description="Every statement cites the signals it rests on." card>
              {d?.evidence.length ? (
                <ul className="flex flex-col gap-4">
                  {d.evidence.map((st, i) => (
                    <li key={i}>
                      <Statement label={st.label} text={st.text}>
                        {cites(st.evidence_ids)}
                      </Statement>
                    </li>
                  ))}
                </ul>
              ) : (
                cites(evidenceIds) ?? <p className="text-ui text-fg-2">{NOT_AVAILABLE}</p>
              )}
              {d?.evidence_urls.length ? (
                <div className="flex flex-col gap-1 border-t border-line pt-3">
                  <p className="text-meta font-medium">Evidence links</p>
                  <ul className="flex flex-col gap-0.5">
                    {d.evidence_urls.map((u) => (
                      <li key={u} className="min-w-0 truncate text-meta">
                        <CopyValue value={u} label="evidence link" open={u}>
                          <a href={u} target="_blank" rel="noreferrer" className="text-sage hover:underline">
                            {u.replace(/^https?:\/\//, "")}
                          </a>
                        </CopyValue>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {d?.dropped ? <p className="text-meta text-fg-2">{d.dropped} statement{d.dropped === 1 ? " was" : "s were"} left out for not citing evidence.</p> : null}
            </Section>

            <Section title="Solution and why it fits" card>
              {d?.solution || d?.why ? (
                <div className="flex flex-col gap-4">
                  {d.solution ? (
                    <Statement label={d.solution.label} text={d.solution.text}>
                      {cites(d.solution.evidence_ids)}
                    </Statement>
                  ) : null}
                  {d.why ? (
                    <Statement label={d.why.label} text={d.why.text}>
                      {cites(d.why.evidence_ids)}
                    </Statement>
                  ) : null}
                </div>
              ) : (
                <p className="text-ui text-fg-2">{offer ? NOT_AVAILABLE : "No offer matches yet. Add your offers in Settings › Business profile."}</p>
              )}
            </Section>

            <Section title="Suggested approach" card>
              {d?.approach || d?.next_action ? (
                <div className="flex flex-col gap-4">
                  {d.approach ? (
                    <Statement label={d.approach.label} text={d.approach.text}>
                      {cites(d.approach.evidence_ids)}
                    </Statement>
                  ) : null}
                  {d.next_action ? (
                    <Statement label={d.next_action.label} text={`Next: ${d.next_action.text}`}>
                      {cites(d.next_action.evidence_ids)}
                    </Statement>
                  ) : null}
                </div>
              ) : (
                <p className="text-ui text-fg-2">{NOT_AVAILABLE}</p>
              )}
            </Section>

            <Section title="History" card flush>
              <ul>
                {history.map((h) => (
                  <li key={h.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 border-t border-line px-4 py-2.5 text-ui first:border-0">
                    <span className="min-w-0 flex-1">{historyText(h)}</span>
                    <span className="text-meta text-fg-2">
                      {h.actor ? (memberName.get(h.actor) ?? "Someone on the team") : "climbOS"} · {formatDateTime(h.at)}
                    </span>
                  </li>
                ))}
                {!history.length ? <li className="px-4 py-3 text-ui text-fg-2">Nothing yet.</li> : null}
              </ul>
            </Section>
          </div>

          <div className="flex min-w-0 flex-col gap-section">
            <Section title="Work on it" card>
              <div className="flex flex-col gap-4">
                <StatusControl slug={slug} id={o.id} initial={o.status} disabled={!canEdit} />
                <AssigneeControl slug={slug} id={o.id} initial={o.assignee ?? ""} members={members} disabled={!canEdit} />
                <NotesField slug={slug} id={o.id} initial={o.notes ?? ""} disabled={!canEdit} />
              </div>
            </Section>

            <Section title="Decision-maker" card>
              {dm || dmContact ? (
                <div className="flex flex-col gap-1">
                  <p className="flex flex-wrap items-center gap-2 text-ui font-medium">
                    {dmContact ? (
                      <Link href={`${base}/contacts/${dmContact.id}`} className="hover:underline">
                        {dm?.name ?? dmContact.full_name ?? "Unnamed"}
                      </Link>
                    ) : (
                      dm?.name
                    )}
                    {dm ? <LabelPill label={dm.label} /> : null}
                  </p>
                  <p className="text-meta text-fg-2">{dm?.role ?? dmContact?.role ?? "Role unknown"}</p>
                  {dm?.why ? <p className="text-meta text-fg-2">{dm.why}</p> : null}
                </div>
              ) : (
                <p className="text-meta text-fg-2">
                  {NOT_AVAILABLE}.{" "}
                  <Link href={companyHref} className="text-sage hover:underline">
                    Enrich {company.name}
                  </Link>{" "}
                  to find its people.
                </p>
              )}
            </Section>

            <Section title="Outreach tasks" card>
              <div className="flex flex-col gap-4">
                {openTasks.length || doneTasks.length ? (
                  <ul className="flex flex-col gap-2">
                    {[...openTasks, ...doneTasks].map((t) => (
                      <li key={t.id} className="flex flex-col gap-0.5">
                        <TaskDone slug={slug} taskId={t.id} done={t.status !== "open"} label={t.title} />
                        <span className="pl-6 text-meta text-fg-2">
                          {[t.contact_id ? `Contact ${personName.get(t.contact_id) ?? "someone"}` : null, t.assignee ? `for ${memberName.get(t.assignee) ?? "someone"}` : null, t.due_at ? `due ${formatDateTime(t.due_at)}` : formatDate(t.created_at)].filter(Boolean).join(" · ")}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {canEdit ? (
                  <OutreachTaskForm
                    slug={slug}
                    id={o.id}
                    suggestedTitle={d?.next_action?.text.replace(/\.$/, "").slice(0, 200) ?? `Reach out to ${company.name}`}
                    contacts={people.map((p) => ({ id: p.id, name: `${p.full_name || p.email || "Unnamed"}${p.role ? `, ${p.role}` : ""}` }))}
                    defaultContact={o.contact_id ?? ""}
                    members={members}
                    defaultAssignee={o.assignee ?? ""}
                  />
                ) : null}
              </div>
            </Section>

            <Section title="Details" card>
              <DetailsList
                items={[
                  {
                    label: "Company",
                    value: (
                      <Link href={companyHref} className="text-sage hover:underline">
                        {company.name}
                      </Link>
                    ),
                  },
                  { label: "Score", value: o.score !== null ? <span className="tnum">{o.score} of 100</span> : NOT_AVAILABLE },
                  { label: "Confidence", value: o.confidence !== null ? <span className="tnum">{Math.round(Number(o.confidence) * 100)}%</span> : NOT_AVAILABLE },
                  { label: "First detected", value: formatDate(o.first_detected_at) },
                  { label: "Last updated", value: formatDate(o.last_updated_at) },
                  { label: "Explained", value: o.explained_at ? formatDate(o.explained_at) : "Not yet" },
                  {
                    label: "Topics",
                    value: topics.length ? (
                      <span className="flex flex-wrap gap-1">
                        {topics.map((t) => (
                          <Pill key={t.id}>{t.name}</Pill>
                        ))}
                      </span>
                    ) : (
                      NOT_AVAILABLE
                    ),
                  },
                  {
                    label: "Signals",
                    value: d?.signals.length
                      ? d.signals.map((k) => (isSignalKind(k) ? KIND_LABEL[k] : isCategory(k) ? CATEGORY_LABEL[k] : k)).join(", ")
                      : NOT_AVAILABLE,
                  },
                ]}
              />
            </Section>
          </div>
        </div>
      </PageBody>
    </>
  );
}
