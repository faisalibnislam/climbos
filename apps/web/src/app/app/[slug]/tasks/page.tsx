import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { PageBody } from "@/components/ui";
import { mustRows } from "@/lib/must";
import { createClient, currentUser } from "@/lib/supabase/server";
import { TASK_COLUMNS, type TaskRow } from "@/lib/tasks";
import { personName, type Person } from "@/lib/user-settings";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageHeader, PageSkeleton } from "../page-header";
import { TasksView } from "./tasks-view";

export const metadata: Metadata = { title: "My tasks" };

type Search = Promise<Record<string, string | string[] | undefined>>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

// My tasks (docs/audit-basics-2026-12.md item 6): Overdue, Today, Upcoming, No due date and Done, for me, for
// everyone, or for one teammate (?who=). ?new=1 opens the new task sheet (⌘K "New task"); ?task=<id> opens one
// (a reminder's link).
export default function TasksPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Search }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} title="My tasks" label="Loading your tasks" />}>
      <TasksContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function TasksContent({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Search }) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const me = await currentUser();
  const whoParam = one(sp.who);
  const who = whoParam === "all" ? "all" : UUID.test(whoParam) ? whoParam : "me";
  const assignee = who === "me" ? (me?.id ?? null) : who === "all" ? null : who;
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const openTask = one(sp.task);
  let openQ = supabase.from("tasks").select(TASK_COLUMNS).eq("workspace_id", ws.id).eq("status", "open");
  let doneQ = supabase.from("tasks").select(TASK_COLUMNS).eq("workspace_id", ws.id).eq("status", "done").gte("done_at", since);
  if (assignee) {
    openQ = openQ.eq("assignee", assignee);
    doneQ = doneQ.eq("assignee", assignee);
  }
  const [openRes, doneRes, membersRes, linkedRes] = await Promise.all([
    openQ.order("due_at", { ascending: true, nullsFirst: false }).limit(500),
    doneQ.order("done_at", { ascending: false }).limit(100),
    supabase.rpc("workspace_member_profiles", { ws: ws.id }),
    // The task a reminder opened, even when it's someone else's or older.
    UUID.test(openTask) ? supabase.from("tasks").select(TASK_COLUMNS).eq("workspace_id", ws.id).eq("id", openTask).limit(1) : Promise.resolve({ data: [], error: null }),
  ]);
  const tasks = [...(mustRows(openRes, "your tasks") as unknown as TaskRow[]), ...(mustRows(doneRes, "your done tasks") as unknown as TaskRow[])];
  const linked = (mustRows(linkedRes as { data: unknown[] | null; error: null }, "the task") as unknown as TaskRow[])[0] ?? null;
  const members = ((membersRes.data ?? []) as (Person & { id: string })[]).map((m) => ({ id: m.id, name: personName(m) }));
  const canEdit = ws.role === "owner" || ws.role === "editor";

  return (
    <>
      <PageHeader title="My tasks" description="Follow-ups and to-dos, with reminders when they're due." />
      <PageBody width="dashboard">
        <TasksView
          slug={slug}
          tasks={tasks}
          members={members}
          me={me?.id ?? null}
          who={who}
          isAdmin={ws.role === "owner"}
          canEdit={canEdit}
          openNew={one(sp.new) === "1"}
          openTask={linked}
        />
      </PageBody>
    </>
  );
}
