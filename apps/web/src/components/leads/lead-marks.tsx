"use client";

// Owner, lead status and tags (docs/audit-basics-2026-12.md items 8 and 9): the pills, the one dialog that sets each
// (from a row menu, a bulk bar with "all matching", a record header or the Unibox), the bulk "Set" menu, a record
// header's row of them, and the Filters popover's fields. Every choice saves at once (autosave); a wait over 0.5 s
// shows a bar with what is happening.

import { Dialog } from "@base-ui/react/dialog";
import { useRouter } from "next/navigation";
import { createContext, useContext, useState, useTransition, type ReactNode } from "react";
import { createTag, deleteTag, setLeadStatus, setOwner, tagRecords, updateTag, type MarkResult } from "@/app/lead-marks-actions";
import { Checkbox, DropdownMenu, Field, MenuItem, Pill, Select, Tooltip, buttonClass, inputClass, toast } from "@/components/ui";
import { dialogBackdropClass, dialogPopupClass } from "@/components/ui/confirm-dialog";
import { IconCheck, IconChevronDown, IconPlus, IconX } from "@/components/icons";
import { ProgressBar } from "@/components/progress";
import { undoTrash } from "@/components/trash/trash-toast";
import { useSlow } from "@/lib/use-slow";
import {
  LEAD_STATUSES,
  LEAD_STATUS_LABEL,
  LEAD_STATUS_TONE,
  TAG_COLORS,
  TAG_COLOR_LABEL,
  TAG_TONE,
  isLeadStatus,
  ownerName,
  type LeadStatus,
  type MarkKind,
  type MarkTarget,
  type Member,
  type Tag,
  type TagColor,
} from "@/lib/lead-marks";

/** What every control needs: the workspace, who is signed in, the team and the workspace's tags. */
export type MarksCtx = { slug: string; me: string | null; members: Member[]; tags: Tag[] };
export type MarkMode = "owner" | "status" | "tags";

const MarksContext = createContext<MarksCtx | null>(null);

/** Gives a page's menus, bulk bar and record header the team and tags once (not once per row). */
export function MarksProvider({ value, children }: { value: MarksCtx; children: ReactNode }) {
  return <MarksContext.Provider value={value}>{children}</MarksContext.Provider>;
}

/** The page's MarksCtx (or the one passed in). */
export function useMarksCtx(ctx?: MarksCtx | null): MarksCtx | null {
  const fromPage = useContext(MarksContext);
  return ctx ?? fromPage;
}

const n = (x: number) => x.toLocaleString("en-GB");

export function StatusPill({ status }: { status: string | null | undefined }) {
  if (!isLeadStatus(status)) return null;
  return <Pill tone={LEAD_STATUS_TONE[status]}>{LEAD_STATUS_LABEL[status]}</Pill>;
}

export function TagPill({ tag }: { tag: Tag }) {
  return (
    <Pill tone={TAG_TONE[tag.color]}>
      <span className="max-w-40 truncate">{tag.name}</span>
    </Pill>
  );
}

/** A record's tags, at most `max` and "+N" (all of them in the tooltip). */
export function TagPills({ list, max = 3 }: { list: Tag[]; max?: number }) {
  if (!list.length) return null;
  const rest = list.length - max;
  return (
    <span className="flex max-w-64 flex-wrap gap-1">
      {list.slice(0, max).map((t) => (
        <TagPill key={t.id} tag={t} />
      ))}
      {rest > 0 ? (
        <Tooltip content={list.map((t) => t.name).join(", ")}>
          <span className="shrink-0">
            <Pill>+{rest}</Pill>
          </span>
        </Tooltip>
      ) : null}
    </span>
  );
}

/** An owner's name as a table cell shows it ("You" for the person signed in). */

/** The Owner cell: the name (the server works it out with ownerName), or "No owner" in grey. */
export function OwnerCell({ name }: { name: string | null }) {
  return name ? <span className="block max-w-36 truncate">{name}</span> : <span className="text-meta text-fg-3">No owner</span>;
}

/** The kind's words: "company", "3 companies", "all 240 matching". */
function whatOf(kind: MarkKind, count: number, all: boolean, name?: string): string {
  if (name && count === 1 && !all) return name;
  const [one, many] = { company: ["company", "companies"], person: ["person", "people"], deal: ["deal", "deals"], thread: ["conversation", "conversations"] }[kind];
  return all ? `all ${n(count)} matching` : `${n(count)} ${count === 1 ? one : many}`;
}

/** Runs a save with a bar after 0.5 s, then says how it went. */
function useSave() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [stage, setStage] = useState("Saving");
  const [error, setError] = useState<string | null>(null);
  const slow = useSlow(pending);
  const run = (label: string, fn: () => Promise<MarkResult | { error?: string }>, after?: (r: MarkResult) => void, quiet = false) =>
    start(async () => {
      setError(null);
      setStage(label);
      const r = (await fn()) as MarkResult;
      if (r?.error) {
        setError(r.error);
        return;
      }
      if (!quiet && r?.ok) toast(r.ok, { tone: "success" });
      router.refresh();
      after?.(r);
    });
  const bar =
    pending && slow ? (
      <div className="flex flex-col gap-1.5" aria-live="polite">
        <ProgressBar label={stage} />
        <p className="text-meta text-fg-2">{stage}…</p>
      </div>
    ) : null;
  return { pending, run, bar, error, setError };
}

const rowClass = "flex h-8 w-full items-center gap-2 rounded-chip px-2 text-left text-ui hover:bg-hover disabled:opacity-60";

function OwnerPanel({ ctx, target, what, current, onDone }: { ctx: MarksCtx; target: MarkTarget; what: string; current?: string | null; onDone: () => void }) {
  const save = useSave();
  const me = ctx.members.find((m) => m.id === ctx.me);
  const others = ctx.members.filter((m) => m.id !== ctx.me);
  const pick = (m: Member | null) => save.run(m ? `Giving ${what} to ${m.id === ctx.me ? "you" : m.name}` : `Taking the owner off ${what}`, () => setOwner(ctx.slug, target, m?.id ?? null, m ? (m.id === ctx.me ? "you" : m.name) : undefined), onDone);
  const row = (m: Member | null, label: string) => {
    const on = current !== undefined && (m?.id ?? null) === (current ?? null);
    return (
      <li key={m?.id ?? "none"}>
        <button type="button" disabled={save.pending} aria-pressed={on} onClick={() => pick(m)} className={rowClass}>
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {on ? <IconCheck className="size-4 text-sage" /> : null}
        </button>
      </li>
    );
  };
  return (
    <>
      <ul className="-mx-1 flex max-h-72 flex-col overflow-y-auto">
        {me ? row(me, `Me (${me.name})`) : null}
        {others.map((m) => row(m, m.name))}
        {row(null, "No owner")}
      </ul>
      {save.bar}
      {save.error ? <p role="alert" className="text-meta text-red">{save.error}</p> : null}
    </>
  );
}

function StatusPanel({ ctx, target, what, current, onDone }: { ctx: MarksCtx; target: MarkTarget; what: string; current?: string | null; onDone: () => void }) {
  const save = useSave();
  return (
    <>
      <ul className="-mx-1 flex flex-col">
        {LEAD_STATUSES.map((s) => (
          <li key={s}>
            <button
              type="button"
              disabled={save.pending}
              aria-pressed={current === s}
              onClick={() => save.run(`Setting ${what} to ${LEAD_STATUS_LABEL[s]}`, () => setLeadStatus(ctx.slug, target, s), onDone)}
              className={rowClass}
            >
              <span className="min-w-0 flex-1">
                <StatusPill status={s} />
              </span>
              {current === s ? <IconCheck className="size-4 text-sage" /> : null}
            </button>
          </li>
        ))}
      </ul>
      {save.bar}
      {save.error ? <p role="alert" className="text-meta text-red">{save.error}</p> : null}
    </>
  );
}

/** Swatches for a tag's colour: the app's green, orange, red and grey. */
function ColorSwatches({ value, onPick, disabled }: { value: TagColor; onPick: (c: TagColor) => void; disabled?: boolean }) {
  const swatch: Record<TagColor, string> = { neutral: "bg-hover", green: "bg-lime-soft", orange: "bg-amber-soft", red: "bg-red-soft" };
  return (
    <span className="flex items-center gap-1" role="group" aria-label="Colour">
      {TAG_COLORS.map((c) => (
        <button
          key={c}
          type="button"
          disabled={disabled}
          aria-pressed={value === c}
          aria-label={TAG_COLOR_LABEL[c]}
          onClick={() => onPick(c)}
          className={`size-5 rounded-tiny border ${swatch[c]} ${value === c ? "border-fg-2" : "border-line"}`}
        />
      ))}
    </span>
  );
}

/** One tag in "Edit tags": its name (saved when you leave the field or press Return), colour and Delete. */
function TagEditRow({ ctx, tag, onChange, onDelete }: { ctx: MarksCtx; tag: Tag; onChange: (t: Tag) => void; onDelete: (t: Tag) => void }) {
  const save = useSave();
  const [name, setName] = useState(tag.name);
  const commit = () => {
    const clean = name.replace(/\s+/g, " ").trim();
    if (!clean || clean === tag.name) return setName(tag.name);
    save.run(`Renaming "${tag.name}"`, async () => {
      const r = await updateTag(ctx.slug, tag.id, { name: clean });
      if (r.tag) onChange(r.tag);
      else setName(tag.name);
      return r;
    }, undefined, true);
  };
  return (
    <li className="flex flex-col gap-1">
      <span className="flex items-center gap-2">
        <input
          aria-label={`Name of ${tag.name}`}
          value={name}
          maxLength={40}
          onChange={(e) => setName(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
            }
          }}
          className={`${inputClass} h-8`}
        />
        <ColorSwatches
          value={tag.color}
          disabled={save.pending}
          onPick={(c) =>
            save.run(`Changing the colour of "${tag.name}"`, async () => {
              const r = await updateTag(ctx.slug, tag.id, { color: c });
              if (r.tag) onChange(r.tag);
              return r;
            }, undefined, true)
          }
        />
        <Tooltip content={`Delete ${tag.name}`}>
          <button type="button" aria-label={`Delete ${tag.name}`} disabled={save.pending} onClick={() => onDelete(tag)} className={buttonClass("ghost", "sm", "w-8 px-0")}>
            <IconX className="size-4" />
          </button>
        </Tooltip>
      </span>
      {save.bar}
      {save.error ? <p role="alert" className="text-meta text-red">{save.error}</p> : null}
    </li>
  );
}

function TagsPanel({ ctx, target, what, current, single, onDone }: { ctx: MarksCtx; target: MarkTarget; what: string; current?: string[]; single: boolean; onDone: () => void }) {
  const router = useRouter();
  const save = useSave();
  const [tags, setTags] = useState<Tag[]>(ctx.tags);
  const [on, setOn] = useState<Set<string>>(new Set(current ?? []));
  const [text, setText] = useState("");
  const [editing, setEditing] = useState(false);
  const clean = text.replace(/\s+/g, " ").trim();
  const shown = tags.filter((t) => !clean || t.name.toLowerCase().includes(clean.toLowerCase()));
  const exact = tags.find((t) => t.name.toLowerCase() === clean.toLowerCase());

  const apply = (tag: Tag, add: boolean) =>
    save.run(`${add ? "Tagging" : "Untagging"} ${what}`, () => tagRecords(ctx.slug, target, [tag.id], add, tag.name), () => {
      if (single) setOn((s) => {
        const next = new Set(s);
        if (add) next.add(tag.id);
        else next.delete(tag.id);
        return next;
      });
    }, single);
  const create = () =>
    save.run(`Adding the tag "${clean}"`, async () => {
      const made = await createTag(ctx.slug, clean);
      if (!made.tag) return { error: made.error ?? "We couldn't add the tag." };
      const tag = made.tag;
      setTags((ts) => (ts.some((t) => t.id === tag.id) ? ts : [...ts, tag].sort((a, b) => a.name.localeCompare(b.name))));
      setText("");
      const r = await tagRecords(ctx.slug, target, [tag.id], true, tag.name);
      if (!r.error && single) setOn((s) => new Set(s).add(tag.id));
      return r;
    }, undefined, single);
  const remove = (tag: Tag) =>
    save.run(`Deleting "${tag.name}"`, async () => {
      const r = await deleteTag(ctx.slug, tag.id);
      if (r.error) return r;
      setTags((ts) => ts.filter((t) => t.id !== tag.id));
      const item = r.undo;
      toast(`Deleted the tag "${tag.name}"`, {
        tone: "success",
        description: "It's off everything it was on. It stays in the Trash for 30 days.",
        action: item ? { label: "Undo", onClick: () => undoTrash(ctx.slug, item, () => router.refresh()) } : undefined,
      });
      return {};
    }, undefined, true);

  if (editing) {
    return (
      <>
        {tags.length ? (
          <ul className="flex max-h-80 flex-col gap-2 overflow-y-auto">
            {tags.map((t) => (
              <TagEditRow key={t.id} ctx={ctx} tag={t} onChange={(x) => setTags((ts) => ts.map((y) => (y.id === x.id ? x : y)))} onDelete={remove} />
            ))}
          </ul>
        ) : (
          <p className="text-meta text-fg-2">No tags yet.</p>
        )}
        {save.bar}
        {save.error ? <p role="alert" className="text-meta text-red">{save.error}</p> : null}
        <div className="flex justify-between gap-2 pt-1">
          <button type="button" className={buttonClass("ghost", "sm")} onClick={() => setEditing(false)}>
            Back to tagging
          </button>
        </div>
      </>
    );
  }

  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!clean) return;
          if (exact) apply(exact, single ? !on.has(exact.id) : true);
          else create();
        }}
      >
        <input aria-label="Find or add a tag" value={text} maxLength={40} onChange={(e) => setText(e.target.value)} placeholder="Find or add a tag" className={inputClass} autoFocus />
      </form>
      <ul className="-mx-1 flex max-h-72 flex-col overflow-y-auto">
        {clean && !exact ? (
          <li>
            <button type="button" disabled={save.pending} onClick={create} className={rowClass}>
              <IconPlus className="size-4 text-fg-3" />
              <span className="min-w-0 truncate">Add tag &ldquo;{clean}&rdquo;</span>
            </button>
          </li>
        ) : null}
        {shown.map((t) =>
          single ? (
            <li key={t.id} className="flex h-8 items-center px-2">
              <Checkbox label={<TagPill tag={t} />} checked={on.has(t.id)} disabled={save.pending} onCheckedChange={(c) => apply(t, !!c)} />
            </li>
          ) : (
            <li key={t.id} className="flex h-8 items-center gap-2 px-2">
              <span className="min-w-0 flex-1">
                <TagPill tag={t} />
              </span>
              <button type="button" disabled={save.pending} onClick={() => apply(t, true)} className={buttonClass("ghost", "sm")}>
                Add
              </button>
              <button type="button" disabled={save.pending} onClick={() => apply(t, false)} className={buttonClass("ghost", "sm")}>
                Remove
              </button>
            </li>
          ),
        )}
        {!tags.length && !clean ? <li className="px-2 text-meta text-fg-2">No tags yet. Type one to add it.</li> : null}
      </ul>
      {save.bar}
      {save.error ? <p role="alert" className="text-meta text-red">{save.error}</p> : null}
      <div className="flex justify-between gap-2 pt-1">
        <button type="button" className={buttonClass("ghost", "sm")} onClick={() => setEditing(true)}>
          Edit tags
        </button>
        <button type="button" className={buttonClass("secondary", "sm")} onClick={onDone}>
          Done
        </button>
      </div>
    </>
  );
}

/**
 * The dialog for one choice: Owner, Lead status or Tags, for one record, the ticked rows or every row the page's
 * filters match. `current` marks what one record has now.
 */
export function MarkDialog({
  ctx: given,
  mode,
  target,
  count = 1,
  name,
  current,
  open,
  onOpenChange,
}: {
  ctx?: MarksCtx;
  mode: MarkMode;
  target: MarkTarget;
  /** How many rows the target is (for the words). */
  count?: number;
  /** One record's name. */
  name?: string;
  current?: { owner?: string | null; status?: string | null; tags?: string[] };
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const ctx = useMarksCtx(given);
  const all = typeof target.query === "string";
  const what = whatOf(target.kind, count, all, name);
  const single = !all && count === 1 && (target.ids?.length ?? 0) === 1;
  const close = () => onOpenChange(false);
  const title = mode === "owner" ? (target.kind === "thread" ? `Assign ${what}` : `Owner of ${what}`) : mode === "status" ? `Lead status of ${what}` : `Tags on ${what}`;
  const sub =
    mode === "owner"
      ? "Someone else you pick is told in their bell."
      : mode === "status"
        ? "Your choice stays. climbOS only suggests Contacted and Replied while nobody picked one."
        : single
          ? "Tick to add, untick to take off."
          : "Add or remove a tag on all of them.";
  if (!ctx) return null;
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className={dialogBackdropClass} />
        <Dialog.Popup className={`${dialogPopupClass} flex flex-col gap-2`}>
          <Dialog.Title className="truncate text-title">{title}</Dialog.Title>
          <Dialog.Description className="text-meta text-fg-2">{sub}</Dialog.Description>
          {mode === "owner" ? (
            <OwnerPanel ctx={ctx} target={target} what={what} current={single ? (current?.owner ?? null) : undefined} onDone={close} />
          ) : mode === "status" ? (
            <StatusPanel ctx={ctx} target={target} what={what} current={single ? current?.status : undefined} onDone={close} />
          ) : (
            <TagsPanel ctx={ctx} target={target} what={what} current={current?.tags} single={single} onDone={close} />
          )}
          {mode !== "tags" ? (
            <div className="flex justify-end pt-1">
              <Dialog.Close className={buttonClass("secondary")}>Cancel</Dialog.Close>
            </div>
          ) : null}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** The modes a kind has: tags and status are for companies and people; deals and conversations have an owner. */
export const modesOf = (kind: MarkKind): MarkMode[] => (kind === "company" || kind === "person" ? ["owner", "status", "tags"] : ["owner"]);
const MODE_ITEM: Record<MarkMode, string> = { owner: "Owner…", status: "Lead status…", tags: "Tags…" };

/** A row menu's items (Owner…, Lead status…, Tags…), opening the dialog through `onPick`. */
export function MarkMenuItems({ kind, onPick }: { kind: MarkKind; onPick: (m: MarkMode) => void }) {
  return (
    <>
      {modesOf(kind).map((m) => (
        // A tick later, so the menu has closed before the dialog takes focus.
        <MenuItem key={m} onClick={() => setTimeout(() => onPick(m), 0)}>
          {kind === "thread" && m === "owner" ? "Assign…" : MODE_ITEM[m]}
        </MenuItem>
      ))}
    </>
  );
}

/**
 * A bulk bar's "Set" menu (Owner, Lead status, Tags), or for deals and conversations an "Assign" button. `query` (the
 * address's params) means every row the filters match; otherwise the ticked `ids`.
 */
export function MarksBulkMenu({ ctx: given, kind, ids, query, count, label }: { ctx?: MarksCtx; kind: MarkKind; ids: string[]; query?: string | null; count: number; label?: string }) {
  const ctx = useMarksCtx(given);
  const [mode, setMode] = useState<MarkMode | null>(null);
  if (!ctx) return null;
  const target: MarkTarget = typeof query === "string" ? { kind, query } : { kind, ids };
  const modes = modesOf(kind);
  return (
    <>
      {modes.length === 1 ? (
        <button type="button" data-bulk-action={label ?? "Assign"} className={buttonClass("secondary", "sm")} onClick={() => setMode("owner")}>
          {label ?? "Assign"}
        </button>
      ) : (
        <DropdownMenu
          side="top"
          align="end"
          trigger={
            <button type="button" data-bulk-action={label ?? "Set"} className={buttonClass("secondary", "sm")}>
              {label ?? "Set"} <IconChevronDown className="size-4 text-fg-3" />
            </button>
          }
        >
          <MarkMenuItems kind={kind} onPick={setMode} />
        </DropdownMenu>
      )}
      {mode ? <MarkDialog ctx={ctx} mode={mode} target={target} count={count} open onOpenChange={(o) => !o && setMode(null)} /> : null}
    </>
  );
}

/**
 * A record page's owner, lead status and tags, under its title: each opens its dialog (read-only for viewers).
 * `auto`: the status was suggested by climbOS, not picked.
 */
export function RecordMarks({
  ctx: given,
  kind,
  id,
  name,
  owner,
  status,
  auto = false,
  tagIds = [],
  canEdit,
}: {
  ctx?: MarksCtx;
  kind: MarkKind;
  id: string;
  name: string;
  owner: string | null;
  status?: string | null;
  auto?: boolean;
  tagIds?: string[];
  canEdit: boolean;
}) {
  const ctx = useMarksCtx(given);
  const [mode, setMode] = useState<MarkMode | null>(null);
  if (!ctx) return null;
  const who = ownerName(ctx, owner);
  const byId = new Map(ctx.tags.map((t) => [t.id, t]));
  const tags = tagIds.map((t) => byId.get(t)).filter((t): t is Tag => !!t);
  const chip = "inline-flex h-7 items-center gap-1 rounded-chip px-2 text-meta text-fg-2 hover:bg-hover disabled:hover:bg-transparent";
  const hasModes = modesOf(kind);
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1" aria-label="Owner, status and tags">
      <button type="button" className={chip} disabled={!canEdit} onClick={() => setMode("owner")}>
        {kind === "thread" ? "Assigned to" : "Owner"}: <span className="font-medium text-fg">{who ?? (kind === "thread" ? "no one" : "none")}</span>
        {canEdit ? <IconChevronDown className="size-3.5 text-fg-3" /> : null}
      </button>
      {hasModes.includes("status") ? (
        <Tooltip content={auto ? "Suggested by climbOS from your emails. Pick one to set it yourself." : "Lead status"}>
          <button type="button" className={chip} disabled={!canEdit} onClick={() => setMode("status")} aria-label={`Lead status: ${isLeadStatus(status) ? LEAD_STATUS_LABEL[status] : "New"}`}>
            <StatusPill status={status ?? "new"} />
            {auto && status !== "new" ? <span className="text-caption text-fg-3">auto</span> : null}
            {canEdit ? <IconChevronDown className="size-3.5 text-fg-3" /> : null}
          </button>
        </Tooltip>
      ) : null}
      {hasModes.includes("tags") ? (
        <span className="flex flex-wrap items-center gap-1">
          {tags.map((t) => (
            <TagPill key={t.id} tag={t} />
          ))}
          {canEdit ? (
            <button type="button" className={chip} onClick={() => setMode("tags")}>
              <IconPlus className="size-3.5" /> {tags.length ? "Tags" : "Add a tag"}
            </button>
          ) : null}
        </span>
      ) : null}
      {mode ? (
        <MarkDialog ctx={ctx} mode={mode} target={{ kind, ids: [id] }} name={name} current={{ owner, status, tags: tagIds }} open onOpenChange={(o) => !o && setMode(null)} />
      ) : null}
    </div>
  );
}

/** The Filters popover's Owner field (?owner=). */
export function OwnerFilterField({ ctx, value, label = "Owner" }: { ctx: Pick<MarksCtx, "me" | "members">; value: string | null; label?: string }) {
  return (
    <Field label={label}>
      <Select
        name="owner"
        defaultValue={value ?? ""}
        options={[
          { value: "", label: "Anyone" },
          { value: "me", label: "Me" },
          { value: "none", label: "No owner" },
          ...ctx.members.filter((m) => m.id !== ctx.me).map((m) => ({ value: m.id, label: m.name })),
        ]}
      />
    </Field>
  );
}

/** The Filters popover's Lead status field (?status=). */
export function StatusFilterField({ value }: { value: string | null }) {
  return (
    <Field label="Lead status">
      <Select name="status" defaultValue={value ?? ""} options={[{ value: "", label: "Any status" }, ...LEAD_STATUSES.map((s) => ({ value: s, label: LEAD_STATUS_LABEL[s] }))]} />
    </Field>
  );
}

/** The Filters popover's Tags field: tick tags, any or all of them (?tags=…&tag_mode=all). */
export function TagsFilterField({ tags, value, all }: { tags: Tag[]; value: string[]; all: boolean }) {
  const [picked, setPicked] = useState<string[]>(value);
  const [every, setEvery] = useState(all);
  if (!tags.length) return null;
  return (
    <Field label="Tags" className="sm:col-span-2">
      <input type="hidden" name="tags" value={picked.join(",")} />
      {every && picked.length > 1 ? <input type="hidden" name="tag_mode" value="all" /> : null}
      <span className="flex max-h-32 flex-wrap gap-x-3 gap-y-1.5 overflow-y-auto">
        {tags.map((t) => (
          <Checkbox
            key={t.id}
            label={<TagPill tag={t} />}
            checked={picked.includes(t.id)}
            onCheckedChange={(c) => setPicked((p) => (c ? [...p, t.id].slice(0, 20) : p.filter((x) => x !== t.id)))}
          />
        ))}
      </span>
      {picked.length > 1 ? (
        <span className="flex items-center gap-1 pt-1" role="group" aria-label="Match">
          {[
            [false, "Any of them"],
            [true, "All of them"],
          ].map(([v, l]) => (
            <button key={String(v)} type="button" aria-pressed={every === v} onClick={() => setEvery(v as boolean)} className={buttonClass(every === v ? "secondary" : "ghost", "sm")}>
              {l as string}
            </button>
          ))}
        </span>
      ) : null}
    </Field>
  );
}
