"use client";
// The top of a record and the list of its fields, drawn the same on its page and in its panel.
import { useState, type ReactNode } from "react";
import type { Field, Item, Kind, Value } from "@climbos/crm";
import { Problem } from "@/lib/call";
import { dotColor } from "./combobox";
import { Avatar, Button, cx, frame, IconButton, Menu, Notice, type Choice, type IconName } from "./kit";
import { MemberPick } from "./lookup";
import { useOnline } from "./states";
import { CopyValue, EditValue, ShowValue } from "./value";

const empty = (v: Value | undefined) => v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length);
const bare = (url: string) => url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
const why = (e: unknown) => (e instanceof Problem ? e.message : "That didn’t save. Try again.");

export function RecordHeader({ kind, item, fields, line, status, primary, menu, onRename, onEdit, canWrite = true, compact }: {
  kind: Kind; item: Item; fields: Field[]; /** Under the name: what they do, where, for whom. */ line?: ReactNode; /** Consent, stage, amount. */ status?: ReactNode;
  primary?: { title: string; icon?: IconName; onClick: () => void }; menu: Choice[]; onRename: (title: string) => Promise<void>; onEdit: (key: string, value: Value) => Promise<void>; canWrite?: boolean; compact?: boolean;
}) {
  const [name, setName] = useState<string | null>(null), [error, setError] = useState<string | null>(null), online = useOnline(), can = canWrite && online, owner = fields.find((f) => f.key === "owner"), stage = fields.find((f) => f.key === "stage")?.choices?.find((c) => c.value === item.values.stage), size = compact ? 32 : 40;
  const save = async () => { const t = name?.trim(); if (!t || t === item.title) { setName(null); return; } try { await onRename(t); setError(null); setName(null); } catch (e) { setError(why(e)); } };
  const reach = fields.filter((f) => ["emails", "phones", "link"].includes(f.type)).flatMap((f) => { const v = item.values[f.key]; return (Array.isArray(v) ? v : typeof v === "string" && v ? [v] : []).map((text) => ({ field: f, text })); });
  return (
    <header className="flex flex-col gap-2">
      <div className="flex items-start gap-3">
        {kind === "deal" ? <span aria-hidden className="mt-0.5 shrink-0 rounded-control" style={{ width: size, height: size, background: stage?.color ? dotColor(stage.color) : "var(--color-press)" }} /> : <Avatar name={item.title} size={size} square={kind === "company"} />}
        <div className="min-w-0 flex-1">
          {name !== null ? <input autoFocus aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} onFocus={(e) => e.target.select()} onBlur={() => void save()} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void save(); } if (e.key === "Escape") { e.stopPropagation(); setName(null); setError(null); } }} maxLength={200} className={cx(frame, "h-8 max-w-[420px] font-semibold")} />
            : <h1 className={cx("min-w-0 break-words font-semibold", compact ? "text-title" : "text-page-title")}>{can ? <button type="button" title="Change the name" onClick={() => setName(item.title)} className="max-w-full rounded-tiny text-left [overflow-wrap:anywhere] hover:bg-hover">{item.title}</button> : item.title}</h1>}
          {line && <p className="truncate text-fg-2">{line}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-2">{primary && <Button kind="primary" icon={primary.icon} disabled={!can} onClick={primary.onClick}>{primary.title}</Button>}<Menu trigger={<IconButton name="ellipsis" title="More" />} items={menu} /></div>
      </div>
      {(status || owner) && <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">{status}{owner && <span className="flex items-center gap-2 text-fg-2">Assigned to <MemberPick label="Assigned to" value={(item.values.owner as string | null) ?? null} disabled={!can} onChange={(v) => { onEdit("owner", v).then(() => setError(null), (e) => setError(why(e))); }} className="w-44" /></span>}</div>}
      {reach.length > 0 && <ul className="flex flex-col gap-x-5 gap-y-1 sm:flex-row sm:flex-wrap">{reach.map((r) => <li key={`${r.field.key}:${r.text}`} className="min-w-0"><CopyValue text={r.text} label={r.field.label}>{r.field.type === "link" ? <a href={/^https?:\/\//i.test(r.text) ? r.text : `https://${r.text}`} target="_blank" rel="noreferrer noopener" className="break-all text-sage hover:underline">{bare(r.text)}</a> : <span className="break-all">{r.text}</span>}</CopyValue></li>)}</ul>}
      {error && <Notice text={error} />}
    </header>
  );
}

/** Every field with its value. A click changes it. */
export function FieldList({ item, fields, shown, onEdit, readOnly, children }: { item: Item; fields: Field[]; /** The rest wait behind "Show all fields". */ shown: string[]; onEdit: (key: string, value: Value) => Promise<void>; readOnly?: boolean; children?: ReactNode }) {
  const [all, setAll] = useState(false), [editing, setEditing] = useState<string | null>(null), [error, setError] = useState<{ key: string; text: string } | null>(null), online = useOnline(), can = !readOnly && online, first = shown.map((k) => fields.find((f) => f.key === k)).filter((f) => f !== undefined), rest = fields.filter((f) => !shown.includes(f.key));
  const save = (f: Field, v: Value) => { setEditing(null); setError(null); if (JSON.stringify(v) !== JSON.stringify(item.values[f.key] ?? null)) onEdit(f.key, v).catch((e) => setError({ key: f.key, text: why(e) })); };
  return (
    <div className="flex flex-col">
      <dl>{(all ? [...first, ...rest] : first).map((f) => { const v = item.values[f.key]; return (
        <div key={f.key} className="grid min-h-8 grid-cols-[132px_minmax(0,1fr)] items-center gap-2">
          <dt className="truncate text-fg-2" title={f.label}>{f.label}</dt>
          <dd className="min-w-0">{editing === f.key ? <EditValue field={f} value={v} onSave={(n) => save(f, n)} onCancel={() => setEditing(null)} />
            : can && !f.fixed ? <div role="button" tabIndex={0} aria-label={`Change ${f.label}`} onClick={(e) => { if (!(e.target as HTMLElement).closest("a,button")) setEditing(f.key); }} onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === "F2")) { e.preventDefault(); setEditing(f.key); } }} className="flex min-h-7 min-w-0 cursor-text items-center rounded-tiny px-1.5 hover:bg-hover">{empty(v) ? <span className="text-fg-3">Add</span> : <ShowValue field={f} value={v} all />}</div>
            : <div className="flex min-h-7 min-w-0 items-center px-1.5">{empty(v) ? <span className="text-fg-3">None</span> : <ShowValue field={f} value={v} all />}</div>}</dd>
          {error?.key === f.key && <p role="alert" className="col-span-2 pb-1 text-meta text-red">{error.text}</p>}
        </div>); })}</dl>
      <div className="mt-1 flex gap-4">{rest.length > 0 && <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className="rounded-tiny text-meta text-sage hover:underline">{all ? "Show fewer fields" : "Show all fields"}</button>}{children}</div>
    </div>
  );
}
