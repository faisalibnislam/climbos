// The company page's History tab: tasks, notes and activity (with logged calls
// and meetings, and tasks), enrichment runs, and the evidence's own history
// (signal status changes and opportunity changes, with who made them).

import Link from "next/link";
import { Pill, Section } from "@/components/ui";
import { formatDateTime } from "@/lib/format";
import { NOT_AVAILABLE, OPPORTUNITY_STATUS_LABEL, SIGNAL_STATUS_LABEL } from "@/lib/intel";
import { mustRows } from "@/lib/must";
import { createClient, currentUser } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { NoteRow } from "@/components/leads/notes-panel";
import { personName, type Person } from "@/lib/user-settings";
import { CompanyNoteForm } from "./company-forms";
import { InteractionLine, LogInteractionButtons } from "@/components/leads/log-interaction";
import { TaskItem, TasksCard } from "@/components/leads/tasks";
import { TASK_COLUMNS, toInteraction, type TaskRow } from "@/lib/tasks";
import { TRIGGER_LABEL, sourceLabel, tabHref, type TabProps } from "./company-shared";
import { BILLING_HIDDEN } from "@/lib/billing-hidden";

type LogRow = { id: number; contact_id: string | null; source: string; ok: boolean; fields: string[]; confidence: number | null; cost_credits: number; paid: boolean; note: string | null; error: string | null };
type RunRow = { id: string; trigger: string; status: string; cost_credits: number; summary: unknown; error: string | null; started_at: string; enrichment_log: LogRow[] };
type SignalChange = { id: number; signal_id: string; field: string; old_value: string | null; new_value: string | null; note: string | null; changed_by: string | null; changed_at: string };
type OppChange = { id: number; opportunity_id: string; action: string; old_value: string | null; new_value: string | null; actor: string | null; at: string; problem?: string };

const when = (iso: string) => formatDateTime(iso);
const statusWord = (v: string | null, labels: Record<string, string>) => (v ? (labels[v] ?? v).toLowerCase() : "–");

function signalChangeText(h: SignalChange): string | null {
  switch (h.field) {
    case "status":
      return `Signal ${statusWord(h.old_value, SIGNAL_STATUS_LABEL)} → ${statusWord(h.new_value, SIGNAL_STATUS_LABEL)}${h.note ? `: ${h.note}` : ""}`;
    case "verification":
      return `Signal verification ${h.old_value ?? "–"} → ${h.new_value ?? "–"}`;
    case "confidence":
      return `Signal confidence ${h.old_value ?? "–"} → ${h.new_value ?? "–"}`;
    case "topic":
      return "Signal moved to another topic";
    default:
      return null;
  }
}

function oppChangeText(h: OppChange, names: Map<string, string>): string {
  const problem = h.problem ? `"${h.problem}"` : "an opportunity";
  switch (h.action) {
    case "created":
      return `Found ${problem}`;
    case "status":
      return `${problem}: ${statusWord(h.old_value, OPPORTUNITY_STATUS_LABEL)} → ${statusWord(h.new_value, OPPORTUNITY_STATUS_LABEL)}`;
    case "assignee":
      return `${problem} assigned to ${h.new_value ? (names.get(h.new_value) ?? "someone on the team") : "nobody"}`;
    case "notes":
      return `Notes on ${problem} changed`;
    case "evidence":
      return `${problem}: evidence ${h.old_value ?? "–"} → ${h.new_value ?? "–"} items`;
    case "explained":
      return `${problem} explained by ${h.new_value === "ai" ? "AI" : "the rules"}`;
    case "task":
      return `Outreach task for ${problem}: ${h.new_value ?? ""}`;
    case "score":
      return `${problem}: score ${h.old_value ?? "–"} → ${h.new_value ?? "–"}`;
    default:
      return `${problem}: ${h.action}`;
  }
}

export async function HistoryTab({ slug, workspaceId, c, canEdit, base }: TabProps) {
  const supabase = await createClient();
  const [timelineRes, runsRes, peopleRes, signalHistRes, oppsRes, membersRes, ws, me, tasksRes] = await Promise.all([
    supabase.from("activities").select("id, title, kind, details, created_at, actor_id, edited_at").eq("company_id", c.id).eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(30),
    // The 10 newest runs, each with its own steps embedded.
    supabase
      .from("enrichment_runs")
      .select("id, trigger, status, cost_credits, summary, error, started_at, enrichment_log(id, contact_id, source, ok, fields, confidence, cost_credits, paid, note, error)")
      .eq("company_id", c.id)
      .eq("workspace_id", workspaceId)
      .order("started_at", { ascending: false })
      .order("id", { referencedTable: "enrichment_log", ascending: true })
      .limit(10)
      .limit(100, { referencedTable: "enrichment_log" }),
    supabase.from("contacts").select("id, full_name").eq("company_id", c.id).eq("workspace_id", workspaceId),
    supabase.from("company_signal_history").select("id, signal_id, field, old_value, new_value, note, changed_by, changed_at").eq("company_id", c.id).eq("workspace_id", workspaceId).neq("field", "recorded").neq("field", "relevance").order("changed_at", { ascending: false }).limit(50),
    supabase.from("opportunities").select("id, problem").eq("company_id", c.id).eq("workspace_id", workspaceId).limit(200),
    supabase.rpc("workspace_member_profiles", { ws: workspaceId }),
    // Notes can be changed or deleted by their author, or by an Owner or Admin (row-level security checks it too).
    workspaceBySlug(slug),
    currentUser(),
    supabase.from("tasks").select(TASK_COLUMNS).eq("company_id", c.id).eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(50),
  ]);
  const tasks = mustRows(tasksRes as unknown as { data: TaskRow[] | null; error: null }, "the company's tasks") as TaskRow[];
  const timeline = mustRows(timelineRes, "the company's activity");
  const runs = mustRows(runsRes, "the enrichment history") as unknown as RunRow[];
  const names = new Map(mustRows(peopleRes, "the company's people").map((p) => [p.id as string, p.full_name as string | null]));
  const signalHistory = mustRows(signalHistRes, "the signal history") as unknown as SignalChange[];
  const problems = new Map(mustRows(oppsRes, "the company's opportunities").map((o) => [o.id as string, o.problem as string]));
  const oppHistory = problems.size
    ? (mustRows(
        await supabase.from("opportunity_history").select("id, opportunity_id, action, old_value, new_value, actor, at").eq("workspace_id", workspaceId).in("opportunity_id", [...problems.keys()]).order("at", { ascending: false }).limit(50),
        "the opportunity history",
      ) as unknown as OppChange[]).map((h) => ({ ...h, problem: problems.get(h.opportunity_id) }))
    : [];
  const team = new Map(((membersRes.data ?? []) as (Person & { id: string })[]).map((m) => [m.id, personName(m)]));
  const members = [...team].map(([id, name]) => ({ id, name }));
  const people = mustRows(peopleRes, "the company's people").map((p) => ({ id: p.id as string, name: (p.full_name as string | null)?.trim() || "Unnamed" }));
  const personNames = Object.fromEntries(people.map((p) => [p.id, p.name]));
  const isAdmin = ws?.role === "owner";
  const taskIds = new Set(tasks.map((t) => t.id));
  // Activities and tasks together, newest first (a task where it was made, or where it was done); the older
  // "Outreach task: …" lines give way to the task itself.
  const merged = [
    ...timeline
      .filter((a) => !(a.kind === "task" && taskIds.has(((a.details ?? {}) as { task_id?: string }).task_id ?? "")))
      .map((a) => ({ key: `a${a.id}`, at: a.created_at as string, a, t: null as TaskRow | null })),
    ...tasks.map((t) => ({ key: `t${t.id}`, at: t.status === "done" && t.done_at ? t.done_at : t.created_at, a: null, t })),
  ].sort((x, y) => y.at.localeCompare(x.at));
  const evidence = [
    ...signalHistory.flatMap((h) => {
      const text = signalChangeText(h);
      return text ? [{ key: `s${h.id}`, at: h.changed_at, text, who: h.changed_by, href: `${tabHref(base, c.id, "signals")}#signal-${h.signal_id}` }] : [];
    }),
    ...oppHistory.map((h) => ({ key: `o${h.id}`, at: h.at, text: oppChangeText(h, team), who: h.actor, href: `/app/${slug}/leads/opportunities/${h.opportunity_id}` })),
  ].sort((a, b) => b.at.localeCompare(a.at));

  return (
    <div className="flex min-w-0 flex-col gap-section">
      <Section title="Tasks" card flush>
        <TasksCard slug={slug} tasks={tasks} members={members} me={me?.id ?? null} isAdmin={isAdmin} canEdit={canEdit} links={{ companyId: c.id }} linkLabel={c.name} />
      </Section>

      <Section
        title="Notes and activity"
        card
        flush
        actions={canEdit ? <LogInteractionButtons slug={slug} people={people} where={{ companyId: c.id }} members={members} me={me?.id ?? null} /> : null}
      >
        {canEdit ? <CompanyNoteForm slug={slug} companyId={c.id} /> : null}
        <ul>
          {merged.map(({ key, a, t }) => {
            if (t) return <TaskItem key={key} slug={slug} task={t} members={members} me={me?.id ?? null} isAdmin={isAdmin} canEdit={canEdit} showLinks={false} />;
            if (!a) return null;
            const logged = toInteraction(a as Parameters<typeof toInteraction>[0]);
            if (logged)
              return (
                <li key={key} className="flex flex-col gap-0.5 border-t border-line px-4 py-2.5 text-ui">
                  <InteractionLine
                    slug={slug}
                    item={logged}
                    whoName={logged.who ? (team.get(logged.who) ?? "Someone on the team") : "climbOS"}
                    names={personNames}
                    canChange={canEdit && (isAdmin || (!!me && logged.who === me.id))}
                    people={people}
                    members={members}
                    me={me?.id ?? null}
                  />
                </li>
              );
            return a.kind === "note" ? (
              <NoteRow
                key={a.id}
                slug={slug}
                note={{
                  id: a.id as number,
                  text: a.title as string,
                  who: (a.actor_id as string | null) ?? null,
                  whoName: a.actor_id ? (team.get(a.actor_id as string) ?? "Someone on the team") : "climbOS",
                  at: a.created_at as string,
                  editedAt: (a.edited_at as string | null) ?? null,
                  canChange: canEdit && (ws?.role === "owner" || (!!me && a.actor_id === me.id)),
                }}
              />
            ) : (
            <li key={a.id} className="flex items-center gap-3 border-t border-line px-4 py-2.5 text-ui">
              <span className={`size-1.5 shrink-0 rounded-full ${a.kind === "note" ? "bg-sage" : "bg-leaf"}`} />
              <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{a.title}</span>
              <span className="shrink-0 text-meta text-fg-2">{when(a.created_at)}</span>
            </li>
            );
          })}
          {!merged.length ? <li className="border-t border-line px-4 py-3 text-ui text-fg-2">Nothing yet. Calls, meetings, notes, tasks and deal changes show here.</li> : null}
        </ul>
      </Section>

      <Section title="Evidence history" description="Signal status changes and opportunity changes, with who made them." card flush>
        <ul>
          {evidence.map((e) => (
            <li key={e.key} className="flex flex-wrap items-center gap-3 border-t border-line px-4 py-2.5 text-ui">
              <Link href={e.href} className="min-w-0 flex-1 hover:underline">
                {e.text}
              </Link>
              <span className="shrink-0 text-meta text-fg-2">
                {e.who ? (team.get(e.who) ?? "Someone on the team") : "climbOS"}, {when(e.at)}
              </span>
            </li>
          ))}
          {!evidence.length ? <li className="border-t border-line px-4 py-3 text-ui text-fg-2">{NOT_AVAILABLE}</li> : null}
        </ul>
      </Section>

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
                      {BILLING_HIDDEN ? null : <>{r.cost_credits ? `${r.cost_credits} credits` : "Free"}, </>}{(TRIGGER_LABEL[r.trigger] ?? "By hand").toLowerCase()}, {when(r.started_at)}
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
                          {l.paid && !BILLING_HIDDEN ? <span className="text-amber">{l.cost_credits} credits</span> : null}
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
    </div>
  );
}
