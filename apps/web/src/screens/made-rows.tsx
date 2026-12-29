"use client";
// What the lists of the critics and of the desk tools share: a row for one thing that was made, renaming it, deleting it, and the projects in the sidebar.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useAct } from "@/lib/call";
import { when } from "@/lib/format";
import { useBelonging } from "@/lib/where";
import { Button, Confirm, cx, Field, Icon, IconButton, Menu, Notice, Sheet, Tag, type IconName } from "@/ui/kit";
import { spends, useApp } from "./app";

/** Being made now, or about to be. */
export const atWork = (r: { status: string }) => r.status === "new" || r.status === "working";

export function RenameSheet({ title, name: was, save, onClose }: { title: string; name: string; save: (name: string) => Promise<unknown>; onClose: () => void }) {
  const [name, setName] = useState(was), { busy, error, act } = useAct(), same = !name.trim() || name.trim() === was;
  return (
    <Sheet open title={title} onClose={onClose} onSubmit={() => { if (!same) void act(async () => { await save(name.trim()); onClose(); }); }} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || same}>{busy ? "Saving…" : "Save"}</Button></>}>
      <Field focus label="Name" maxLength={120} value={name} onChange={setName} />
      {error && <div className="pt-3"><Notice text={error} /></div>}
    </Sheet>
  );
}
/** Asks before one thing is deleted for good. `what` is what it is called in a sentence, such as "review". */
export function DeleteAsk({ what, open, drop, onClose, onDone }: { what: string; open: boolean; drop: () => Promise<unknown>; onClose: () => void; onDone?: () => void }) {
  const { busy, error, act } = useAct();
  return <Confirm open={open} title={`Delete this ${what}?`} text="It goes away for the whole team, and its link stops working. It can’t be brought back." busy={busy && `Deleting the ${what}`} error={error} actions={[{ title: "Delete", danger: true, stays: true, onClick: () => void act(async () => { await drop(); onClose(); onDone?.(); }) }]} onClose={onClose} />;
}
/** One thing as a row: what it is called, what it says first or how far it is, and what can be done with it. */
export function MadeRow({ r, href, icon, says, side, what, rename, drop }: { r: { title: string; status: string; createdAt: number; mayDelete: boolean }; href: string; icon: IconName; says: string | null; /** Below the date. */ side?: string; what: string; rename: (title: string) => Promise<unknown>; drop: () => Promise<unknown> }) {
  const { role } = useApp(), [sheet, setSheet] = useState<"rename" | "delete" | null>(null);
  return (
    <div className="flex items-center gap-1 pr-2 hover:bg-surface-2">
      <Link href={href} className="flex min-h-15 min-w-0 flex-1 items-center gap-3 px-4 py-2.5 outline-offset-[-2px]">
        <span className="grid size-8 shrink-0 place-items-center rounded-control bg-surface-2 text-fg-2"><Icon name={icon} size={14} /></span>
        <span className="min-w-0 flex-1"><span className="block truncate font-medium">{r.title}</span><span className={cx("block truncate", r.status === "stopped" ? "text-amber" : "text-fg-2")}>{says}</span></span>
        <span className="shrink-0 text-right text-meta text-fg-2 @max-[640px]/page:hidden"><span className="block">{when(r.createdAt)}</span>{side && <span className="block">{side}</span>}</span>
        {atWork(r) && <Tag text="Working" />}
      </Link>
      {spends(role) && <Menu trigger={<IconButton name="ellipsis" kind="ghost" title={`More for ${r.title}`} />} items={[{ title: "Rename…", icon: "pen", onClick: () => setSheet("rename") }, ...(r.mayDelete ? [{ title: "Delete…", icon: "trash" as IconName, danger: true, onClick: () => setSheet("delete") }] : [])]} />}
      {sheet === "rename" && <RenameSheet title={`Rename ${what}`} name={r.title} save={rename} onClose={() => setSheet(null)} />}
      <DeleteAsk what={what} open={sheet === "delete"} drop={drop} onClose={() => setSheet(null)} />
    </div>
  );
}

export type SideProject = { host: string; name: string; count: number };
/** The projects of these rows, the newest row's first. */
export const projectsOf = (rows: readonly { host: string | null; project: string | null }[]): SideProject[] => [...Map.groupBy(rows.filter((r) => r.host !== null), (r) => r.host!)].map(([host, its]) => ({ host, name: its[0]!.project ?? host, count: its.length }));
/** In the sidebar, in place of the projects of visitor tests: the tool's projects, and while something is searched for, what it made too. */
export function SideList({ find, projects, rows, label, none, here }: { find: string; projects: (SideProject & { href: string })[]; /** What the tool made, found by name. */ rows: { id: string; title: string; icon: IconName; href: string }[]; label: string; none: string; /** Whether this address is the page that is open. */ here: (href: string) => boolean }) {
  const belongs = useBelonging(), router = useRouter(), q = find.trim().toLowerCase(), shown = projects.filter((p) => !q || p.name.toLowerCase().includes(q)), found = q ? rows.filter((r) => r.title.toLowerCase().includes(q)).slice(0, 8) : [];
  return (
    <div className="flex min-h-0 flex-1 flex-col [@media(max-height:600px)]:min-h-52 [@media(max-height:600px)]:shrink-0">
      {projects.length > 0 && <p className="flex h-8 items-center gap-2.5 px-2.5 text-ui text-fg-2"><Icon name="globe" size={14} /><span className="flex-1">Projects</span><span className="text-caption tabular-nums">{projects.length}</span></p>}
      <ul className="min-h-0 flex-1 overflow-y-auto" aria-label={label}>
        {shown.map((p) => { const on = here(p.href) || belongs === p.host; return <li key={p.host}><Link href={p.href} aria-current={on ? "page" : undefined} className={cx("flex min-h-9 items-center gap-2.5 rounded-control px-2.5 py-1.5", on ? "bg-press font-medium" : "hover:bg-hover")}><Icon name={p.host === p.name ? "globe" : "folder"} size={13} className="text-fg-2" /><span className="min-w-0 flex-1 truncate">{p.name}</span><span className="text-caption font-normal tabular-nums text-fg-2">{p.count || ""}</span></Link></li>; })}
        {found.map((r) => <li key={r.id}><button type="button" onClick={() => router.push(r.href)} className="flex min-h-9 w-full items-center gap-2.5 rounded-control px-2.5 py-1.5 text-left hover:bg-hover"><Icon name={r.icon} size={13} className="text-fg-2" /><span className="min-w-0 flex-1 truncate">{r.title}</span></button></li>)}
        {q && !shown.length && !found.length && <li className="px-2.5 py-2 text-meta text-fg-2">{none}</li>}
      </ul>
    </div>
  );
}
