"use client";

// My tasks' list: the groups (Overdue, Today, Upcoming, No due date, Done), whose tasks (me, everyone, one
// teammate), New task, and each task's tick, snooze, edit and delete (components/leads/tasks.tsx).

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { EmptyState, Section, Select } from "@/components/ui";
import { NewTaskButton, TaskDialog, TaskItem } from "@/components/leads/tasks";
import { IconCircleCheck } from "@/components/icons";
import { TASK_GROUP_LABEL, groupTasks, type Member, type TaskGroup, type TaskRow } from "@/lib/tasks";

const ORDER: TaskGroup[] = ["overdue", "today", "upcoming", "someday", "done"];

export function TasksView({
  slug,
  tasks,
  members,
  me,
  who,
  isAdmin,
  canEdit,
  openNew,
  openTask,
}: {
  slug: string;
  tasks: TaskRow[];
  members: Member[];
  me: string | null;
  who: string;
  isAdmin: boolean;
  canEdit: boolean;
  openNew: boolean;
  openTask: TaskRow | null;
}) {
  const router = useRouter();
  const path = usePathname();
  // Grouped by this Mac's clock and time zone, once it's on the page (never on the server's).
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(t);
  }, []);
  const [newOpen, setNewOpen] = useState(openNew && canEdit);
  const [shown, setShown] = useState<TaskRow | null>(openTask);
  // Drop ?new and ?task once they've opened their sheet, so a reload doesn't open it again.
  const clearParam = () => {
    const sp = new URLSearchParams(window.location.search);
    sp.delete("new");
    sp.delete("task");
    router.replace(`${path}${sp.size ? `?${sp}` : ""}`, { scroll: false });
  };
  const groups = groupTasks(tasks, now ?? new Date(0));
  const options = [
    { value: "me", label: "My tasks" },
    { value: "all", label: "Everyone's tasks" },
    ...members.filter((m) => m.id !== me).map((m) => ({ value: m.id, label: `${m.name}'s tasks` })),
  ];
  const setWho = (v: string) => {
    const sp = new URLSearchParams(window.location.search);
    if (v === "me") sp.delete("who");
    else sp.set("who", v);
    sp.delete("new");
    sp.delete("task");
    router.push(`${path}${sp.size ? `?${sp}` : ""}`, { scroll: false });
  };
  const empty = !tasks.length;
  return (
    <div className="flex flex-col gap-section">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Select aria-label="Whose tasks" value={who} onValueChange={setWho} options={options} className="w-56" />
        {canEdit ? <NewTaskButton slug={slug} members={members} me={me} variant="primary" /> : null}
      </div>
      {empty ? (
        <EmptyState
          icon={<IconCircleCheck />}
          title={who === "me" ? "No tasks for you" : "No tasks here"}
          body="Add one here, or from a person, company or deal. Due tasks remind you in the bell."
        />
      ) : now ? (
        ORDER.filter((g) => groups[g].length).map((g) => (
          <Section key={g} title={`${TASK_GROUP_LABEL[g]} (${groups[g].length})`} card flush>
            <ul className="pt-2">
              {groups[g].map((t) => (
                <TaskItem key={t.id} slug={slug} task={t} members={members} me={me} isAdmin={isAdmin} canEdit={canEdit} now={now} />
              ))}
            </ul>
          </Section>
        ))
      ) : null}
      {canEdit ? (
        <TaskDialog
          slug={slug}
          open={newOpen}
          onOpenChange={(o) => {
            setNewOpen(o);
            if (!o) clearParam();
          }}
          members={members}
          me={me}
        />
      ) : null}
      {shown ? (
        <TaskDialog
          slug={slug}
          open={!!shown}
          onOpenChange={(o) => {
            if (!o) {
              setShown(null);
              clearParam();
            }
          }}
          members={members}
          me={me}
          task={shown}
        />
      ) : null}
    </div>
  );
}
