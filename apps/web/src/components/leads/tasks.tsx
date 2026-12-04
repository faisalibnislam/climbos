"use client";

// Tasks (docs/audit-basics-2026-12.md item 6): the task sheet (new or open one; an open task's fields autosave),
// "New task" buttons for any page, one task's row (tick to complete, snooze, edit, delete) and the Tasks card on
// the person, company and deal pages. My tasks (app/app/[slug]/tasks) lists them in groups.
//
// UNIBOX HOOK: a reply in the Unibox can become a task with <TaskDialog open onOpenChange slug members me
// links={{ contactId, companyId }} source="unibox" details={{ thread_id }} defaults={{ title: `Reply to ${name}` }} />
// (outreach/unibox/conversation.tsx's "More" menu is the place; it isn't wired there yet).

import { Dialog } from "@base-ui/react/dialog";
import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";
import { createTask, deleteTask, setTaskDone, updateTask } from "@/app/task-actions";
import { Button, Checkbox, DateTimePicker, DropdownMenu, Field, MenuItem, MenuSeparator, Select, buttonClass, inputClass, textareaClass, toast, useConfirm } from "@/components/ui";
import { dialogBackdropClass, dialogPopupClass } from "@/components/ui/confirm-dialog";
import { IconEllipsis, IconPlus } from "@/components/icons";
import { formatDateTime } from "@/lib/format";
import { fromLocalInput, localInput, snoozeChoices, taskAbout, taskGroup, type Member, type TaskLinks, type TaskRow } from "@/lib/tasks";

const popupClass = `${dialogPopupClass.replace("max-w-[440px]", "max-w-[520px]")} max-h-[calc(100dvh-2rem)] overflow-y-auto`;

const memberOptions = (members: Member[], me: string | null) => [
  ...(me ? [{ value: me, label: `Me (${members.find((m) => m.id === me)?.name ?? "you"})` }] : []),
  ...members.filter((m) => m.id !== me).map((m) => ({ value: m.id, label: m.name })),
];

export type TaskDialogProps = {
  slug: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  members: Member[];
  me: string | null;
  /** An existing task: its fields autosave. Without one, the sheet makes a new task. */
  task?: TaskRow | null;
  links?: TaskLinks;
  /** What the new task is about, shown under the title ("For Ana Lee"). */
  linkLabel?: string | null;
  defaults?: { title?: string; dueAt?: string | null; assignee?: string | null };
  source?: "manual" | "unibox";
  details?: Record<string, string>;
  onCreated?: (id: string) => void;
};

export function TaskDialog(p: TaskDialogProps) {
  return (
    <Dialog.Root open={p.open} onOpenChange={p.onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className={dialogBackdropClass} />
        <Dialog.Popup className={popupClass}>
          <Dialog.Title className="text-title">{p.task ? "Task" : "New task"}</Dialog.Title>
          <Dialog.Description className="mt-1 text-body text-fg-2">
            {p.task ? "Changes save as you go." : p.linkLabel ? `For ${p.linkLabel}.` : "Due dates remind whoever it's for."}
          </Dialog.Description>
          <div className="mt-4">{p.open ? p.task ? <EditTask {...p} task={p.task} /> : <NewTask {...p} /> : null}</div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function NewTask({ slug, members, me, links, defaults, source, details, onOpenChange, onCreated }: TaskDialogProps) {
  const [title, setTitle] = useState(defaults?.title ?? "");
  const [due, setDue] = useState(localInput(defaults?.dueAt ?? null));
  const [assignee, setAssignee] = useState(defaults?.assignee ?? me ?? "");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const save = () =>
    start(async () => {
      const r = await createTask(slug, { title, dueAt: fromLocalInput(due), assignee: assignee || null, notes, links, source, details }).catch(() => ({ error: "The task wasn't saved. Try again." }));
      if ("error" in r) return setError(r.error);
      toast(due ? `Task added. We'll remind ${assignee && assignee !== me ? (members.find((m) => m.id === assignee)?.name ?? "them") : "you"} when it's due.` : "Task added", { tone: "success" });
      onOpenChange(false);
      if (r.id) onCreated?.(r.id);
    });
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <Field label="Task">
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="Call Ana about pricing" className={inputClass} autoFocus />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <span className="text-ui font-medium text-fg">Due</span>
          <DateTimePicker aria-label="Due" value={due} onValueChange={setDue} />
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-ui font-medium text-fg">For</span>
          <Select aria-label="For" value={assignee} onValueChange={setAssignee} options={memberOptions(members, me)} />
        </div>
      </div>
      <Field label="Notes">
        <textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={4000} rows={3} placeholder="Optional" className={textareaClass} />
      </Field>
      {error ? (
        <span role="alert" className="text-meta text-red">
          {error}
        </span>
      ) : null}
      <div className="flex justify-end gap-2">
        <Dialog.Close className={buttonClass("ghost")}>Cancel</Dialog.Close>
        <Button type="submit" pending={pending} disabled={title.trim().length < 2}>
          Add task
        </Button>
      </div>
    </form>
  );
}

function EditTask({ slug, members, me, task, onOpenChange }: TaskDialogProps & { task: TaskRow }) {
  const [title, setTitle] = useState(task.title);
  const [due, setDue] = useState(localInput(task.due_at));
  const [assignee, setAssignee] = useState(task.assignee ?? "");
  const [notes, setNotes] = useState(task.notes ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [, start] = useTransition();
  const saveField = (patch: Parameters<typeof updateTask>[2]) =>
    start(async () => {
      const r = await updateTask(slug, task.id, patch).catch(() => ({ error: "Couldn't save the task. Try again." }));
      if ("error" in r) {
        setError(r.error);
        setSaved(null);
      } else {
        setError(null);
        setSaved("Saved");
      }
    });
  // Notes save a moment after typing stops.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  const about = taskAbout(task);
  const options = memberOptions(members, me);
  if (assignee && !options.some((o) => o.value === assignee)) options.push({ value: assignee, label: "Someone no longer on the team" });
  return (
    <div className="flex flex-col gap-3">
      <Field label="Task">
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => title.trim() !== task.title && title.trim().length >= 2 && saveField({ title })}
          maxLength={200}
          className={inputClass}
        />
      </Field>
      {about.length ? <p className="-mt-1 text-meta text-fg-2">For {about.join(" · ")}</p> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <span className="text-ui font-medium text-fg">Due</span>
          <DateTimePicker
            aria-label="Due"
            value={due}
            onValueChange={(v) => {
              setDue(v);
              saveField({ dueAt: fromLocalInput(v) });
            }}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-ui font-medium text-fg">For</span>
          <Select
            aria-label="For"
            value={assignee}
            onValueChange={(v) => {
              setAssignee(v);
              saveField({ assignee: v || null });
            }}
            options={options}
          />
        </div>
      </div>
      <Field label="Notes">
        <textarea
          value={notes}
          onChange={(e) => {
            const v = e.target.value;
            setNotes(v);
            if (timer.current) clearTimeout(timer.current);
            timer.current = setTimeout(() => saveField({ notes: v }), 700);
          }}
          maxLength={4000}
          rows={3}
          placeholder="Optional"
          className={textareaClass}
        />
      </Field>
      <div className="flex items-center justify-between gap-2">
        <span role={error ? "alert" : "status"} className={`text-meta ${error ? "text-red" : "text-fg-2"}`}>
          {error ?? saved ?? ""}
        </span>
        <button type="button" className={buttonClass("secondary")} onClick={() => onOpenChange(false)}>
          Done
        </button>
      </div>
    </div>
  );
}

/** "New task" for a page: opens the sheet with the page's record linked. */
export function NewTaskButton({
  label = "New task",
  variant = "secondary",
  size = "md",
  ...p
}: Omit<TaskDialogProps, "open" | "onOpenChange" | "task"> & { label?: string; variant?: "primary" | "secondary" | "ghost"; size?: "sm" | "md" }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={buttonClass(variant, size)} onClick={() => setOpen(true)} data-record-action="new-task">
        <IconPlus className="size-3.5" /> {label}
      </button>
      <TaskDialog {...p} open={open} onOpenChange={setOpen} />
    </>
  );
}

/** One task: tick to complete, the title opens it, ⋯ snoozes or deletes. */
export function TaskItem({
  slug,
  task,
  members,
  me,
  isAdmin,
  canEdit,
  showLinks = true,
  now,
}: {
  slug: string;
  task: TaskRow;
  members: Member[];
  me: string | null;
  isAdmin: boolean;
  canEdit: boolean;
  showLinks?: boolean;
  now?: Date;
}) {
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(task.status === "done");
  useEffect(() => setDone(task.status === "done"), [task.status]);
  const [pending, start] = useTransition();
  const confirm = useConfirm();
  const group = taskGroup({ status: done ? "done" : "open", due_at: task.due_at }, now);
  const name = (id: string | null) => (id ? (members.find((m) => m.id === id)?.name ?? "Someone on the team") : null);
  const base = `/app/${slug}/leads`;
  const links = showLinks
    ? [
        task.contact_id && task.contacts ? { href: `${base}/contacts/${task.contact_id}`, label: task.contacts.full_name?.trim() || task.contacts.email || "A person" } : null,
        task.company_id && task.companies ? { href: `${base}/companies/${task.company_id}`, label: task.companies.name ?? "A company" } : null,
        task.deal_id && task.deals ? { href: `${base}/pipeline/${task.deal_id}`, label: task.deals.title ?? "A deal" } : null,
        task.opportunity_id && task.opportunities ? { href: `${base}/opportunities/${task.opportunity_id}`, label: task.opportunities.problem ?? "An opportunity" } : null,
      ].filter((x): x is { href: string; label: string } => !!x)
    : [];
  const canDelete = canEdit && (isAdmin || (!!me && (task.created_by === me || task.assignee === me)));
  const toggle = (next: boolean) => {
    setDone(next);
    start(async () => {
      const r = await setTaskDone(slug, task.id, next).catch(() => ({ error: "Couldn't update the task. Try again." }));
      if ("error" in r) {
        setDone(!next);
        toast(r.error, { tone: "error" });
      } else toast(next ? "Done" : "Opened again", { tone: "success", action: { label: "Undo", onClick: () => void setTaskDone(slug, task.id, !next) } });
    });
  };
  const snooze = (at: Date, label: string) =>
    start(async () => {
      const r = await updateTask(slug, task.id, { dueAt: at.toISOString() }).catch(() => ({ error: "Couldn't snooze the task. Try again." }));
      if ("error" in r) toast(r.error, { tone: "error" });
      else toast(`Snoozed: ${label.toLowerCase()}`, { tone: "success" });
    });
  const remove = async () => {
    const yes = await confirm({ title: "Delete this task?", body: "It's removed for everyone on the team. This can't be undone.", confirmLabel: "Delete task", destructive: true });
    if (!yes) return;
    start(async () => {
      const r = await deleteTask(slug, task.id).catch(() => ({ error: "Couldn't delete the task. Try again." }));
      if ("error" in r) toast(r.error, { tone: "error" });
      else toast("Task deleted", { tone: "success" });
    });
  };
  const assignee = name(task.assignee);
  return (
    <li className="flex items-start gap-3 border-t border-line px-4 py-2.5 text-ui" data-task={task.id}>
      <span className="pt-0.5">
        <Checkbox checked={done} disabled={!canEdit || pending} onCheckedChange={(v) => toggle(!!v)} aria-label={done ? `Open "${task.title}" again` : `Complete "${task.title}"`} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <button type="button" className={`min-w-0 text-left [overflow-wrap:anywhere] hover:underline ${done ? "text-fg-2 line-through" : ""}`} onClick={() => setOpen(true)}>
          {task.title}
        </button>
        <span className="flex flex-wrap items-center gap-x-1.5 text-meta text-fg-2">
          {task.due_at ? <span className={`tnum ${group === "overdue" ? "text-red" : ""}`}>{done ? "Was due" : group === "overdue" ? "Overdue" : "Due"} {formatDateTime(task.due_at)}</span> : <span>No due date</span>}
          {assignee && task.assignee !== me ? <span>· for {assignee}</span> : null}
          {links.map((l) => (
            <span key={l.href} className="min-w-0">
              ·{" "}
              <Link href={l.href} className="text-sage hover:underline">
                {l.label}
              </Link>
            </span>
          ))}
          {done && task.done_at ? <span className="tnum">· done {formatDateTime(task.done_at)}</span> : null}
        </span>
        {task.notes ? <span className="line-clamp-2 whitespace-pre-wrap break-words text-meta text-fg-2">{task.notes}</span> : null}
      </span>
      {canEdit ? (
        <DropdownMenu
          align="end"
          trigger={
            <button type="button" className={buttonClass("ghost", "sm")} aria-label={`More for "${task.title}"`} disabled={pending}>
              <IconEllipsis className="size-3.5" />
            </button>
          }
        >
          <MenuItem onClick={() => setOpen(true)}>Edit…</MenuItem>
          {!done ? (
            <>
              <MenuSeparator />
              {snoozeChoices(now).map((c) => (
                <MenuItem key={c.label} onClick={() => snooze(c.at, c.label)}>
                  Snooze: {c.label.toLowerCase()}
                </MenuItem>
              ))}
            </>
          ) : null}
          {canDelete ? (
            <>
              <MenuSeparator />
              <MenuItem tone="danger" onClick={() => void remove()}>
                Delete…
              </MenuItem>
            </>
          ) : null}
        </DropdownMenu>
      ) : null}
      <TaskDialog slug={slug} open={open} onOpenChange={setOpen} members={members} me={me} task={task} />
    </li>
  );
}

/** The Tasks card on a person, company or deal page: open tasks first, then the five newest done. */
export function TasksCard({
  slug,
  tasks,
  members,
  me,
  isAdmin,
  canEdit,
  links,
  linkLabel,
}: {
  slug: string;
  tasks: TaskRow[];
  members: Member[];
  me: string | null;
  isAdmin: boolean;
  canEdit: boolean;
  links: TaskLinks;
  linkLabel: string;
}) {
  const open = tasks.filter((t) => t.status === "open").sort((a, b) => (a.due_at ?? "9").localeCompare(b.due_at ?? "9"));
  const done = tasks.filter((t) => t.status === "done").slice(0, 5);
  return (
    <div className="flex flex-col">
      <ul>
        {[...open, ...done].map((t) => (
          <TaskItem key={t.id} slug={slug} task={t} members={members} me={me} isAdmin={isAdmin} canEdit={canEdit} showLinks={false} />
        ))}
        {!open.length && !done.length ? <li className="px-4 pb-3 text-ui text-fg-2">No tasks yet.</li> : null}
      </ul>
      {canEdit ? (
        <div className="border-t border-line px-4 py-2.5">
          <NewTaskButton slug={slug} members={members} me={me} links={links} linkLabel={linkLabel} variant="ghost" size="sm" label="Add a task" />
        </div>
      ) : null}
    </div>
  );
}
