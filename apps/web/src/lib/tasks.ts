// Tasks and logged calls and meetings (docs/audit-basics-2026-12.md items 6 and 15): the shapes the pages read,
// and the pure rules they share (which group a task is in, the snooze choices, the outcome words). The database
// side is supabase/migrations/20261226500300_tasks_and_logged_calls.sql; the actions are app/task-actions.ts.

/** The columns every task list reads, with the names of what it's linked to. */
export const TASK_COLUMNS =
  "id, title, notes, due_at, status, assignee, created_by, created_at, done_at, source, details, contact_id, company_id, deal_id, opportunity_id, contacts(full_name, email), companies(name), deals(title), opportunities(problem)";

export type TaskRow = {
  id: string;
  title: string;
  notes: string | null;
  due_at: string | null;
  status: "open" | "done";
  assignee: string | null;
  created_by: string | null;
  created_at: string;
  done_at: string | null;
  source: string;
  details: Record<string, unknown> | null;
  contact_id: string | null;
  company_id: string | null;
  deal_id: string | null;
  opportunity_id: string | null;
  contacts?: { full_name: string | null; email: string | null } | null;
  companies?: { name: string | null } | null;
  deals?: { title: string | null } | null;
  opportunities?: { problem: string | null } | null;
};

/** What a new task is linked to (the page it was made on). */
export type TaskLinks = { contactId?: string | null; companyId?: string | null; dealId?: string | null; opportunityId?: string | null };

export type Member = { id: string; name: string };

export type TaskGroup = "overdue" | "today" | "upcoming" | "someday" | "done";

export const TASK_GROUP_LABEL: Record<TaskGroup, string> = { overdue: "Overdue", today: "Today", upcoming: "Upcoming", someday: "No due date", done: "Done" };

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

/** Which group a task is in, by the local day: due earlier than now is overdue, later today is today. */
export function taskGroup(t: Pick<TaskRow, "status" | "due_at">, now = new Date()): TaskGroup {
  if (t.status === "done") return "done";
  if (!t.due_at) return "someday";
  const due = new Date(t.due_at);
  if (due.getTime() < now.getTime()) return "overdue";
  return dayKey(due) === dayKey(now) ? "today" : "upcoming";
}

/** Tasks in their groups, in the order people work through them: soonest first, done newest first. */
export function groupTasks<T extends Pick<TaskRow, "status" | "due_at" | "done_at" | "created_at">>(tasks: T[], now = new Date()): Record<TaskGroup, T[]> {
  const out: Record<TaskGroup, T[]> = { overdue: [], today: [], upcoming: [], someday: [], done: [] };
  for (const t of tasks) out[taskGroup(t, now)].push(t);
  const byDue = (a: T, b: T) => (a.due_at ?? "").localeCompare(b.due_at ?? "") || a.created_at.localeCompare(b.created_at);
  out.overdue.sort(byDue);
  out.today.sort(byDue);
  out.upcoming.sort(byDue);
  out.someday.sort((a, b) => b.created_at.localeCompare(a.created_at));
  out.done.sort((a, b) => (b.done_at ?? b.created_at).localeCompare(a.done_at ?? a.created_at));
  return out;
}

/** Snooze choices from now: in an hour, tomorrow at 9:00, next Monday at 9:00. */
export function snoozeChoices(now = new Date()): { label: string; at: Date }[] {
  const at9 = (d: Date) => {
    const x = new Date(d);
    x.setHours(9, 0, 0, 0);
    return x;
  };
  const tomorrow = at9(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
  const daysToMonday = ((8 - now.getDay()) % 7) || 7;
  const monday = at9(new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysToMonday));
  return [
    { label: "In an hour", at: new Date(now.getTime() + 3_600_000) },
    { label: "Tomorrow, 09:00", at: tomorrow },
    { label: "Next Monday, 09:00", at: monday },
  ];
}

/** "YYYY-MM-DDTHH:mm" in local time (the date-and-time field's value) for a moment, and back. */
export function localInput(d: Date | string | null | undefined): string {
  if (!d) return "";
  const x = typeof d === "string" ? new Date(d) : d;
  if (Number.isNaN(x.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}T${p(x.getHours())}:${p(x.getMinutes())}`;
}

export function fromLocalInput(v: string): string | null {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** The names a task is linked to, for its second line: "Ana Lee · Acme · Acme rollout". */
export function taskAbout(t: TaskRow): string[] {
  return [
    t.contacts ? t.contacts.full_name?.trim() || t.contacts.email || "A person" : null,
    t.companies?.name ?? null,
    t.deals?.title ?? null,
    t.opportunities?.problem ?? null,
  ].filter((x): x is string => !!x);
}

// ---------------------------------------------------------------- calls and meetings

export type InteractionKind = "call" | "meeting";

export const OUTCOMES: Record<InteractionKind, { value: string; label: string }[]> = {
  call: [
    { value: "connected", label: "Connected" },
    { value: "no_answer", label: "No answer" },
    { value: "left_voicemail", label: "Left a voicemail" },
    { value: "wrong_number", label: "Wrong number" },
  ],
  meeting: [
    { value: "held", label: "Held" },
    { value: "no_show", label: "No-show" },
    { value: "rescheduled", label: "Rescheduled" },
  ],
};

export function outcomeLabel(kind: string, outcome: string | null | undefined): string | null {
  if (!outcome) return null;
  return OUTCOMES[kind as InteractionKind]?.find((o) => o.value === outcome)?.label ?? outcome;
}

/** A logged call or meeting as the timelines show it. */
export type Interaction = {
  id: number;
  kind: InteractionKind;
  at: string;
  title: string;
  outcome: string | null;
  durationMin: number | null;
  notes: string | null;
  attendees: string[];
  who: string | null;
  editedAt: string | null;
  followUpTaskId: string | null;
};

export function toInteraction(a: { id: number; kind: string; title: string; details: Record<string, unknown> | null; actor_id: string | null; created_at: string; edited_at?: string | null }): Interaction | null {
  if (a.kind !== "call" && a.kind !== "meeting") return null;
  const d = a.details ?? {};
  return {
    id: a.id,
    kind: a.kind,
    at: a.created_at,
    title: a.title,
    outcome: typeof d.outcome === "string" ? d.outcome : null,
    durationMin: typeof d.duration_min === "number" ? d.duration_min : null,
    notes: typeof d.notes === "string" ? d.notes : null,
    attendees: Array.isArray(d.attendees) ? (d.attendees as unknown[]).filter((x): x is string => typeof x === "string") : [],
    who: a.actor_id,
    editedAt: a.edited_at ?? null,
    followUpTaskId: typeof d.follow_up_task_id === "string" ? d.follow_up_task_id : null,
  };
}

/** "25 min", "1 h 30 min". */
export function durationText(min: number | null): string | null {
  if (min === null || min === undefined) return null;
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}
