"use client";

// Log a call or a meeting (docs/audit-basics-2026-12.md item 15) from the person, company and deal pages: when,
// how long, the outcome, notes, who was there (people at the company) and an optional follow-up task. It joins the
// timelines and moves "Last contacted" for everyone who was there. Whoever logged it, or an Owner or Admin, can
// change or delete it. (These are logged calls and meetings, not the content Calendar.)

import { Dialog } from "@base-ui/react/dialog";
import { useState, useTransition } from "react";
import { deleteInteraction, logInteraction, updateInteraction } from "@/app/task-actions";
import { Button, Checkbox, DateTimePicker, DropdownMenu, Field, MenuItem, MenuSeparator, NumberInput, Select, buttonClass, inputClass, textareaClass, toast, useConfirm } from "@/components/ui";
import { IconChevronDown } from "@/components/icons";
import { TaskDialog } from "./tasks";
import { dialogBackdropClass, dialogPopupClass } from "@/components/ui/confirm-dialog";
import { formatDateTime } from "@/lib/format";
import { OUTCOMES, durationText, fromLocalInput, localInput, outcomeLabel, type Interaction, type InteractionKind, type Member, type TaskLinks } from "@/lib/tasks";

const popupClass = `${dialogPopupClass.replace("max-w-[440px]", "max-w-[560px]")} max-h-[calc(100dvh-2rem)] overflow-y-auto`;

export type PersonOption = { id: string; name: string };

const KIND_WORD: Record<InteractionKind, string> = { call: "call", meeting: "meeting" };

/** Now, to the minute below. */
const nowInput = () => {
  const d = new Date();
  d.setSeconds(0, 0);
  return localInput(d);
};

type Where = { companyId?: string | null; dealId?: string | null };

export function InteractionDialog({
  slug,
  kind,
  open,
  onOpenChange,
  people,
  preselect = [],
  where = {},
  members,
  me,
  existing,
}: {
  slug: string;
  kind: InteractionKind;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Who could have been there: people at the company (and the page's person). */
  people: PersonOption[];
  preselect?: string[];
  where?: Where;
  members: Member[];
  me: string | null;
  /** A logged one to change. */
  existing?: Interaction | null;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className={dialogBackdropClass} />
        <Dialog.Popup className={popupClass}>
          <Dialog.Title className="text-title">{existing ? `Logged ${KIND_WORD[kind]}` : kind === "call" ? "Log a call" : "Log a meeting"}</Dialog.Title>
          <Dialog.Description className="mt-1 text-body text-fg-2">It shows in the history and updates Last contacted.</Dialog.Description>
          <div className="mt-4">
            {open ? <InteractionForm slug={slug} kind={kind} people={people} preselect={preselect} where={where} members={members} me={me} existing={existing ?? null} onDone={() => onOpenChange(false)} /> : null}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function InteractionForm({
  slug,
  kind,
  people,
  preselect,
  where,
  members,
  me,
  existing,
  onDone,
}: {
  slug: string;
  kind: InteractionKind;
  people: PersonOption[];
  preselect: string[];
  where: Where;
  members: Member[];
  me: string | null;
  existing: Interaction | null;
  onDone: () => void;
}) {
  const [at, setAt] = useState(existing ? localInput(existing.at) : nowInput());
  const [duration, setDuration] = useState<number | null>(existing?.durationMin ?? null);
  const [outcome, setOutcome] = useState(existing?.outcome ?? "");
  const [notes, setNotes] = useState(existing?.notes ?? "");
  const [attendees, setAttendees] = useState<string[]>(existing?.attendees ?? preselect);
  const [follow, setFollow] = useState(false);
  const [fTitle, setFTitle] = useState(kind === "call" ? "Call back" : "Follow up on the meeting");
  const [fDue, setFDue] = useState("");
  const [fFor, setFFor] = useState(me ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  // People logged earlier who are no longer offered still show, so saving never drops them silently.
  const offered = [...people, ...(existing?.attendees ?? []).filter((id) => !people.some((p) => p.id === id)).map((id) => ({ id, name: "Someone no longer listed" }))];
  const save = () =>
    start(async () => {
      const when = fromLocalInput(at);
      if (!when) return setError("Say when it happened.");
      const r = existing
        ? await updateInteraction(slug, existing.id, { at: when, durationMin: duration, outcome: outcome || null, notes, attendees }).catch(() => ({ error: "Couldn't save it. Try again." }))
        : await logInteraction(slug, {
            kind,
            at: when,
            durationMin: duration,
            outcome: outcome || null,
            notes,
            attendees,
            companyId: where.companyId ?? null,
            dealId: where.dealId ?? null,
            followUp: follow ? { title: fTitle, dueAt: fromLocalInput(fDue), assignee: fFor || null } : null,
          }).catch(() => ({ error: `The ${kind} wasn't logged. Try again.` }));
      if ("error" in r) return setError(r.error);
      toast(existing ? "Saved" : follow ? `${kind === "call" ? "Call" : "Meeting"} logged, with a follow-up task` : `${kind === "call" ? "Call" : "Meeting"} logged`, { tone: "success" });
      onDone();
    });
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_8rem]">
        <div className="flex flex-col gap-1.5">
          <span className="text-ui font-medium text-fg">When</span>
          <DateTimePicker aria-label="When" value={at} onValueChange={setAt} max={nowInput()} required />
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-ui font-medium text-fg">Minutes</span>
          <NumberInput aria-label="Minutes" value={duration} onValueChange={setDuration} min={0} max={1440} placeholder="Optional" />
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-ui font-medium text-fg">Outcome</span>
        <Select aria-label="Outcome" value={outcome} onValueChange={setOutcome} placeholder="Pick one" options={OUTCOMES[kind]} />
      </div>
      {offered.length ? (
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1.5 text-ui font-medium text-fg">{kind === "call" ? "Who you spoke to" : "Who was there"}</legend>
          <div className="flex max-h-40 flex-col gap-1.5 overflow-y-auto">
            {offered.map((p) => (
              <Checkbox
                key={p.id}
                label={p.name}
                checked={attendees.includes(p.id)}
                onCheckedChange={(v) => setAttendees((a) => (v ? [...a.filter((x) => x !== p.id), p.id] : a.filter((x) => x !== p.id)))}
              />
            ))}
          </div>
        </fieldset>
      ) : null}
      <Field label="Notes">
        <textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={4000} rows={3} placeholder="What was said, what's next" className={textareaClass} />
      </Field>
      {!existing ? (
        <div className="flex flex-col gap-2">
          <Checkbox label="Add a follow-up task" checked={follow} onCheckedChange={setFollow} />
          {follow ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Task" className="sm:col-span-2">
                <input value={fTitle} onChange={(e) => setFTitle(e.target.value)} maxLength={200} className={inputClass} />
              </Field>
              <div className="flex flex-col gap-1.5">
                <span className="text-ui font-medium text-fg">Due</span>
                <DateTimePicker aria-label="Follow-up due" value={fDue} onValueChange={setFDue} />
              </div>
              <div className="flex flex-col gap-1.5">
                <span className="text-ui font-medium text-fg">For</span>
                <Select aria-label="Follow-up for" value={fFor} onValueChange={setFFor} options={members.map((m) => ({ value: m.id, label: m.id === me ? `Me (${m.name})` : m.name }))} />
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
      {error ? (
        <span role="alert" className="text-meta text-red">
          {error}
        </span>
      ) : null}
      <div className="flex justify-end gap-2">
        <Dialog.Close className={buttonClass("ghost")}>Cancel</Dialog.Close>
        <Button type="submit" pending={pending} disabled={!at || (follow && fTitle.trim().length < 2)}>
          {existing ? "Save" : kind === "call" ? "Log call" : "Log meeting"}
        </Button>
      </div>
    </form>
  );
}

/** "Log call" and "Log meeting" for a page's header. */
export function LogInteractionButtons({ size = "sm", ...p }: { slug: string; people: PersonOption[]; preselect?: string[]; where?: Where; members: Member[]; me: string | null; size?: "sm" | "md" }) {
  const [kind, setKind] = useState<InteractionKind | null>(null);
  return (
    <>
      <button type="button" className={buttonClass("secondary", size)} onClick={() => setKind("call")} data-record-action="log-call">
        Log call
      </button>
      <button type="button" className={buttonClass("secondary", size)} onClick={() => setKind("meeting")} data-record-action="log-meeting">
        Log meeting
      </button>
      <InteractionDialog {...p} kind={kind ?? "call"} open={!!kind} onOpenChange={(o) => !o && setKind(null)} />
    </>
  );
}

/** The company and deal headers' "Log" menu: Log a call, Log a meeting, New task. */
export function RecordLogMenu({
  slug,
  people,
  preselect,
  where,
  members,
  me,
  taskLinks,
  linkLabel,
}: {
  slug: string;
  people: PersonOption[];
  preselect?: string[];
  where: Where;
  members: Member[];
  me: string | null;
  taskLinks: TaskLinks;
  linkLabel: string;
}) {
  const [kind, setKind] = useState<InteractionKind | null>(null);
  const [task, setTask] = useState(false);
  return (
    <>
      <DropdownMenu
        align="end"
        trigger={
          <button type="button" className={buttonClass("secondary")} data-record-action="log-menu">
            Log <IconChevronDown className="size-3.5" />
          </button>
        }
      >
        <MenuItem onClick={() => setKind("call")}>Log a call…</MenuItem>
        <MenuItem onClick={() => setKind("meeting")}>Log a meeting…</MenuItem>
        <MenuSeparator />
        <MenuItem onClick={() => setTask(true)}>New task…</MenuItem>
      </DropdownMenu>
      <InteractionDialog slug={slug} kind={kind ?? "call"} open={!!kind} onOpenChange={(o) => !o && setKind(null)} people={people} preselect={preselect} where={where} members={members} me={me} />
      <TaskDialog slug={slug} open={task} onOpenChange={setTask} members={members} me={me} links={taskLinks} linkLabel={linkLabel} />
    </>
  );
}

/** A logged call or meeting in a timeline, with Edit and Delete for whoever logged it or an Owner or Admin. */
export function InteractionLine({
  slug,
  item,
  whoName,
  names,
  canChange,
  people,
  members,
  me,
}: {
  slug: string;
  item: Interaction;
  whoName: string;
  /** People's names by id, for the attendees. */
  names: Record<string, string>;
  canChange: boolean;
  people: PersonOption[];
  members: Member[];
  me: string | null;
}) {
  const [editing, setEditing] = useState(false);
  const [pending, start] = useTransition();
  const confirm = useConfirm();
  const remove = async () => {
    const yes = await confirm({ title: `Delete this ${KIND_WORD[item.kind]}?`, body: "It's removed for everyone on the team, and Last contacted is worked out again. This can't be undone.", confirmLabel: "Delete", destructive: true });
    if (!yes) return;
    start(async () => {
      const r = await deleteInteraction(slug, item.id).catch(() => ({ error: "Couldn't delete it. Try again." }));
      if ("error" in r) toast(r.error, { tone: "error" });
      else toast(`${item.kind === "call" ? "Call" : "Meeting"} deleted`, { tone: "success" });
    });
  };
  const who = item.attendees.map((id) => names[id] ?? people.find((p) => p.id === id)?.name).filter(Boolean) as string[];
  return (
    <>
      <span className="min-w-0 [overflow-wrap:anywhere]">
        <span className="font-medium">{item.kind === "call" ? "Call" : "Meeting"}</span>
        {who.length ? ` with ${who.join(", ")}` : null}
      </span>
      {item.notes ? <span className="line-clamp-4 whitespace-pre-wrap break-words text-fg-2">{item.notes}</span> : null}
      <span className="flex flex-wrap items-center gap-x-2 text-meta text-fg-2">
        <span className="tnum">{[outcomeLabel(item.kind, item.outcome), durationText(item.durationMin), whoName, formatDateTime(item.at)].filter(Boolean).join(" · ")}</span>
        {item.editedAt ? <span>· edited</span> : null}
        {canChange ? (
          <span className="ml-auto flex gap-1">
            <button type="button" className={buttonClass("ghost", "sm")} onClick={() => setEditing(true)} disabled={pending}>
              Edit
            </button>
            <button type="button" className={buttonClass("ghost", "sm", "text-red")} onClick={() => void remove()} disabled={pending}>
              Delete
            </button>
          </span>
        ) : null}
      </span>
      {canChange ? <InteractionDialog slug={slug} kind={item.kind} open={editing} onOpenChange={setEditing} people={people} members={members} me={me} existing={item} /> : null}
    </>
  );
}
