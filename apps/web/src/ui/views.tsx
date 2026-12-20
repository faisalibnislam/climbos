"use client";
// The strip above a table: saved views, find, filters and columns.
import { useState, type ReactNode } from "react";
import type { Field as Column } from "@climbos/crm";
import { Button, Check, Confirm, cx, Field, Icon, IconButton, Menu, Popover, Radios, Search, Sheet, type Choice } from "./kit";
import { complete, FilterBuilder, FilterChips, type AnyFilter } from "./filters";

export type SavedView = { id: string; name: string; shared: boolean; /** "All people" and "My people" can't be renamed or deleted. */ fixed?: boolean };
export function ViewBar({ views, at, onPick, onNew, onRename, onShare, onDuplicate, onDelete, canShare, changed, find, onFind, findWord, names, fields, filter, onFilter, filterOpen, onFilterOpen, count, columns, onColumns, always, more = [], children }: {
  views: SavedView[]; at: string; onPick: (id: string) => void; onNew?: (name: string, shared: boolean) => Promise<void>; onRename?: (id: string, name: string) => Promise<void>; onShare?: (id: string, shared: boolean) => Promise<void>; onDuplicate?: (id: string) => void; onDelete?: (id: string) => Promise<void>; canShare: boolean;
  /** A member changed a shared view, for themself only. */ changed?: { onSave?: () => void; onBack: () => void } | null;
  find: string; onFind: (t: string) => void; findWord: string; names: string; fields: Column[]; filter: AnyFilter; onFilter: (f: AnyFilter) => void; filterOpen: boolean; onFilterOpen: (o: boolean) => void; count?: number;
  /** Left out where columns make no sense, such as a board. */ columns?: string[]; onColumns?: (keys: string[]) => void; /** The first column, which stays. */ always?: string; more?: Choice[]; children?: ReactNode;
}) {
  const [makes, setMakes] = useState<"new" | "rename" | null>(null), [name, setName] = useState(""), [who, setWho] = useState<"me" | "team">("me"), [deletes, setDeletes] = useState(false), [search, setSearch] = useState(""), now = views.find((v) => v.id === at), on = filter.rules.filter(complete).length;
  const order = columns ? [...columns.flatMap((k) => fields.find((f) => f.key === k) ?? []), ...fields.filter((f) => !columns.includes(f.key))] : [], shown = order.filter((f) => f.label.toLowerCase().includes(search.trim().toLowerCase()));
  const shift = (k: string, by: number) => { const l = [...columns!], n = l.indexOf(k), t = n + by; if (n < 0 || t < (always ? 1 : 0) || t >= l.length) return; [l[n], l[t]] = [l[t]!, l[n]!]; onColumns!(l); };
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <div role="tablist" aria-label="Views" className="-mb-px flex min-w-0 flex-1 basis-60 items-center gap-4 overflow-x-auto [scrollbar-width:none]">
          {views.map((v) => <button key={v.id} type="button" role="tab" aria-selected={v.id === at} onClick={() => onPick(v.id)} className={cx("flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 outline-offset-[-2px]", v.id === at ? "border-fg font-medium text-fg" : "border-transparent text-fg-2 hover:text-fg")}>{v.name}{!v.fixed && !v.shared && <Icon name="lock" size={9} label="Only you see this view" className="text-fg-3" />}</button>)}
          {onNew && <IconButton name="plus" title="Save as a new view" kind="ghost" onClick={() => { setName(""); setWho("me"); setMakes("new"); }} />}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 pb-1.5">
          <div data-table-find><Search value={find} onChange={onFind} placeholder={findWord} className="w-44" /></div>
          <Popover label="Filter" width={600} align="end" open={filterOpen} onOpenChange={onFilterOpen} trigger={<Button icon="filter" className={on ? "!border-line-3" : ""}>Filter{on > 0 && <span className="tabular-nums text-sage">{on}</span>}</Button>}><FilterBuilder fields={fields} value={filter} onChange={onFilter} names={names} count={{ n: count }} /></Popover>
          {columns && onColumns && <Popover label="Columns" width={280} align="end" trigger={<Button icon="table-columns">Columns</Button>}>
            <div className="flex flex-col gap-2"><Search value={search} onChange={setSearch} placeholder="Find a column" /><ul className="max-h-80 overflow-y-auto">{shown.map((f) => { const is = columns.includes(f.key); return <li key={f.key} className="group flex items-center"><div className="min-w-0 flex-1"><Check label={f.label} on={is} onChange={(v) => { if (f.key === always) return; onColumns(v ? [...columns, f.key] : columns.filter((k) => k !== f.key)); }} /></div>{is && f.key !== always && <span className="flex opacity-0 focus-within:opacity-100 group-hover:opacity-100 max-sm:opacity-100"><IconButton name="arrow-up" title="Move it earlier" kind="ghost" onClick={() => shift(f.key, -1)} /><IconButton name="arrow-down" title="Move it later" kind="ghost" onClick={() => shift(f.key, 1)} /></span>}</li>; })}</ul></div>
          </Popover>}
          {children}
          {(more.length > 0 || (now && !now.fixed) || onDuplicate) && <Menu trigger={<IconButton name="ellipsis" title="More" kind="ghost" />} items={[
            ...(now && !now.fixed && onRename ? [{ title: "Rename this view", icon: "pen" as const, onClick: () => { setName(now.name); setMakes("rename"); } }] : []), ...(now && onDuplicate ? [{ title: "Duplicate this view", icon: "clone" as const, onClick: () => onDuplicate(now.id) }] : []),
            ...(now && !now.fixed && onShare && canShare ? [{ title: now.shared ? "Only me" : "Share with the team", icon: "users" as const, onClick: () => void onShare(now.id, !now.shared) }] : []), ...(now && !now.fixed && onDelete ? [{ title: "Delete this view…", icon: "trash" as const, danger: true, onClick: () => setDeletes(true) }] : []),
            ...(more.length ? [null, ...more] : []),
          ]} />}
        </div>
      </div>
      <FilterChips fields={fields} value={filter} onChange={onFilter} onOpen={() => onFilterOpen(true)} />
      {changed && <div className="flex flex-wrap items-center gap-2 pb-2 text-meta text-fg-2">You changed this view, for you only.{changed.onSave && <button type="button" onClick={changed.onSave} className="rounded-tiny text-sage hover:underline">Save for the team</button>}<button type="button" onClick={changed.onBack} className="rounded-tiny text-sage hover:underline">Put it back</button></div>}
      <Sheet open={Boolean(makes)} title={makes === "rename" ? "Rename this view" : "New view"} width="max-w-[420px]" onClose={() => setMakes(null)} onSubmit={() => { const t = name.trim(); if (!t) return; setMakes(null); void (makes === "rename" ? onRename?.(at, t) : onNew?.(t, who === "team")); }} footer={<><Button onClick={() => setMakes(null)}>Cancel</Button><Button kind="primary" type="submit" disabled={!name.trim()}>Save</Button></>}>
        <div className="flex flex-col gap-3"><Field focus label="Name" placeholder="Name of the view" value={name} onChange={setName} maxLength={60} />{makes === "new" && canShare && <Radios label="Who sees it" value={who} options={[{ id: "me", title: "Only me", note: "Nobody else sees it." }, { id: "team", title: "The team", note: "Everyone in the team sees it." }]} onChange={setWho} />}</div>
      </Sheet>
      <Confirm open={deletes} title={`Delete “${now?.name}”?`} text="Only the view goes away. Nothing in it is deleted." actions={[{ title: "Delete", danger: true, onClick: () => void onDelete?.(at) }]} onClose={() => setDeletes(false)} />
    </div>
  );
}
