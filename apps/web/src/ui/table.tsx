"use client";
// The one table: thousands of rows, edited in place, pasted into from a spreadsheet, and usable from the keyboard.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Field as Column, FieldType, Filter, Sort, Value } from "@climbos/crm";
import { blank, cash, fromWords, isMoney, words } from "@/lib/values";
import { Box, cx, Button, Confirm, Icon, Menu, Notice, useNarrow, Waiting, type Choice } from "./kit";
import { useLookup } from "./lookup";
import { useOnline } from "./states";
import { toast, undoable } from "./toast";
import { EditValue, ShowValue } from "./value";

export type TableColumn<R> = { key: string; title: string; type: FieldType | "custom"; field?: Column; width?: number; /** Off for what climbOS fills in. */ edit?: boolean; sum?: "sum" | null; cell?: (row: R) => ReactNode; /** The field it sorts by when that isn't its own. false: can't be sorted. */ sort?: string | false };
export type TableView = { filter: Filter; sort: Sort | null; columns: string[]; widths: Record<string, number> };
export type Edit = { id: string; key: string; value: Value };
const WIDTH: Record<string, number> = { text: 200, long: 240, emails: 240, phones: 160, link: 220, number: 96, money: 120, date: 120, time: 160, choice: 140, choices: 200, record: 180, member: 160, yes: 72, rating: 96, place: 180, custom: 160 };
const ROW = 36, right = (t: string) => t === "number" || t === "money";
type Shown = { text: string; n: number | null };

export function DataTable<R extends { id: string }>({ label, things, columns, view, onView, rows, total, more, onMore, error, valueOf, onEdit, onOpen, openId, nameOf, selected, onSelect, actions, totals, empty, readOnly, onFilter, onHide, keys, brief }: {
  label: string; /** one and many: ["person", "people"] */ things: [string, string]; /** What one is called, when the first column is drawn by hand. */ nameOf?: (row: R) => string; /** The second line on a phone, when the first two columns don't say it. */ brief?: (row: R) => string; columns: TableColumn<R>[]; view: TableView; onView: (part: Partial<TableView>) => void;
  rows: R[] | undefined; total: number | undefined; more: boolean; onMore: () => void; error?: string | null;
  valueOf: (row: R, key: string) => Value | undefined; onEdit?: (changes: Edit[]) => Promise<void>; onOpen: (row: R) => void; openId?: string | null;
  selected: string[] | "all"; onSelect: (ids: string[] | "all") => void; actions?: (count: number) => ReactNode; /** Sums for everything that matches, from the server. */ totals?: Record<string, number>;
  empty: ReactNode; /** Why nothing can be changed here. */ readOnly?: string; onFilter?: (key: string) => void; onHide?: (key: string) => void; /** More keys, such as / for Find. */ keys?: Record<string, () => void>;
}) {
  const online = useOnline(), narrow = useNarrow(), { members } = useLookup(), box = useRef<HTMLDivElement>(null), [scroll, setScroll] = useState({ top: 0, height: 600 });
  const [at, setAt] = useState<{ r: number; c: number } | null>(null), [editing, setEditing] = useState<{ start?: string } | null>(null), [mine, setMine] = useState<Map<string, Value>>(new Map()), [sizes, setSizes] = useState<Record<string, number>>({}), last = useRef<number | null>(null), [picking, setPicking] = useState(false);
  const [asks, setAsks] = useState<{ edits: Edit[]; bad: number } | null>(null), list = rows ?? [], cols = useMemo(() => columns.filter((c) => view.columns.includes(c.key)).sort((a, b) => view.columns.indexOf(a.key) - view.columns.indexOf(b.key)), [columns, view.columns]);
  const width = (c: TableColumn<R>) => sizes[c.key] ?? view.widths[c.key] ?? c.width ?? WIDTH[c.type] ?? 160, all = selected === "all", picked = useMemo(() => new Set(all ? [] : selected), [all, selected]), is = (id: string) => all || picked.has(id), count = all ? (total ?? list.length) : selected.length;
  const get = useCallback((r: R, key: string) => (mine.has(`${r.id} ${key}`) ? mine.get(`${r.id} ${key}`) : valueOf(r, key)), [mine, valueOf]);
  const can = (c: TableColumn<R> | undefined) => Boolean(c && onEdit && !readOnly && online && c.type !== "custom" && c.edit !== false && c.field && !c.field.fixed), shape = (c: TableColumn<R>) => c.field ?? { label: c.title, type: c.type as FieldType };
  const name = (r: R) => { if (nameOf) return nameOf(r); const c = cols[0]; return c && c.type !== "custom" ? words(shape(c), get(r, c.key)) || `this ${things[0]}` : `this ${things[0]}`; };

  // Windowing: every row is the same height, so what is on screen is arithmetic.
  useLayoutEffect(() => { const el = box.current; if (!el) return; const read = () => setScroll({ top: el.scrollTop, height: el.clientHeight }); read(); const o = new ResizeObserver(read); o.observe(el); return () => o.disconnect(); }, [rows === undefined, narrow]);
  const tall = narrow ? 60 : ROW, from = Math.max(0, Math.floor(scroll.top / tall) - 10), to = Math.min(list.length, Math.ceil((scroll.top + scroll.height) / tall) + 10), asked = useRef(0);
  useEffect(() => { if (more && rows && to >= rows.length - 20 && asked.current !== rows.length) { asked.current = rows.length; onMore(); } }, [more, rows, to, onMore]);
  useEffect(() => { asked.current = 0; }, [view.filter, view.sort]);
  // What the server sends wins once it says the same, so a change never flickers back.
  useEffect(() => { if (mine.size && rows) { const left = new Map([...mine].filter(([k, v]) => { const i = k.indexOf(" "), r = rows.find((x) => x.id === k.slice(0, i)); return r && JSON.stringify(valueOf(r, k.slice(i + 1)) ?? null) !== JSON.stringify(v ?? null); })); if (left.size !== mine.size) setMine(left); } }, [rows]); // eslint-disable-line react-hooks/exhaustive-deps
  const show = (r: number, c: number) => { const el = box.current; if (!el) return; const y = r * ROW; if (y < el.scrollTop) el.scrollTop = y; else if (y + ROW * 2 > el.scrollTop + el.clientHeight - 32) el.scrollTop = y + ROW * 3 - el.clientHeight + 32; if (c > 0) { const x = cols.slice(1, c).reduce((n, k) => n + width(k), 0), fixed = 36 + width(cols[0]!), w = width(cols[c]!); if (x < el.scrollLeft) el.scrollLeft = x; else if (fixed + x + w > el.scrollLeft + el.clientWidth) el.scrollLeft = fixed + x + w - el.clientWidth; } };
  const move = (r: number, c: number) => { const next = { r: Math.min(Math.max(r, 0), list.length - 1), c: Math.min(Math.max(c, 0), cols.length - 1) }; setAt(next); show(next.r, next.c); };

  const apply = async (edits: Edit[], say: string, undo = true): Promise<void> => {
    if (!edits.length || !onEdit) return;
    const was = edits.map((e) => ({ ...e, value: (get(list.find((r) => r.id === e.id)!, e.key) ?? null) as Value }));
    const put = (l: Edit[]) => setMine((m) => { const n = new Map(m); for (const e of l) n.set(`${e.id} ${e.key}`, e.value); return n; }), drop = () => setMine((m) => { const n = new Map(m); for (const e of edits) n.delete(`${e.id} ${e.key}`); return n; });
    put(edits);
    try { await onEdit(edits); if (undo) undoable({ text: say, undo: async () => { put(was); try { await onEdit(was); } catch (e) { put(edits); throw e; } } }); } catch (e) { drop(); toast({ text: e instanceof Error && e.message ? e.message : "That change wasn’t saved.", tone: "red" }); }
  };
  const save = (row: R, c: TableColumn<R>, value: Value, then?: "down" | "right" | "left") => {
    setEditing(null); box.current?.focus({ preventScroll: true });
    if (JSON.stringify(value ?? null) !== JSON.stringify(get(row, c.key) ?? null) && !(blank(value) && blank(get(row, c.key)))) void apply([{ id: row.id, key: c.key, value }], `Changed ${c.title.toLowerCase()} for ${name(row)}.`);
    if (at && then) move(at.r + (then === "down" ? 1 : 0), at.c + (then === "right" ? 1 : then === "left" ? -1 : 0));
  };
  const paste = (text: string) => {
    if (!at) return; const grid = text.replace(/\r/g, "").replace(/\n$/, "").split("\n").map((l) => l.split("\t")), edits: Edit[] = []; let bad = 0;
    grid.forEach((line, i) => line.forEach((t, j) => { const r = list[at.r + i], c = cols[at.c + j]; if (!r || !c) return; if (!can(c)) { bad++; return; } const v = c.type === "member" ? (members?.find((m) => m.title.toLowerCase() === t.trim().toLowerCase())?.id ?? (t.trim() ? undefined : null)) : fromWords(c.field!, t, get(r, c.key)); if (v === undefined) bad++; else edits.push({ id: r.id, key: c.key, value: v }); }));
    const over = edits.filter((e) => !blank(get(list.find((r) => r.id === e.id)!, e.key))).length;
    if (!edits.length) { toast({ text: bad ? "Nothing pasted: it doesn’t fit these columns." : "There was nothing to paste." }); return; }
    if (over > 50) setAsks({ edits, bad }); else void pasted(edits, bad);
  };
  const pasted = (edits: Edit[], bad: number) => apply(edits, `Pasted ${edits.length.toLocaleString()} ${edits.length === 1 ? "value" : "values"}.${bad ? ` ${bad.toLocaleString()} didn’t fit.` : ""}`);
  const pick = (n: number, on: boolean, range?: boolean) => {
    const r = list[n]; if (!r) return; const now = new Set(all ? list.map((x) => x.id) : selected);
    const ids = range && last.current !== null ? list.slice(Math.min(last.current, n), Math.max(last.current, n) + 1).map((x) => x.id) : [r.id];
    for (const id of ids) if (on) now.add(id); else now.delete(id); last.current = n; onSelect([...now]);
  };
  const key = (e: React.KeyboardEvent) => {
    if (editing || (e.target instanceof HTMLElement && e.target.closest("input,textarea,[role=menu],[role=listbox]"))) return;
    const command = e.metaKey || e.ctrlKey, k = e.key, c = at && cols[at.c], r = at && list[at.r], stop = () => { e.preventDefault(); e.stopPropagation(); };
    if (command && k.toLowerCase() === "a") { stop(); onSelect(list.map((x) => x.id)); return; }
    if (command && k.toLowerCase() === "c" && c && r && c.type !== "custom" && !getSelection()?.toString()) { stop(); void navigator.clipboard.writeText(words(shape(c), get(r, c.key), (id) => members?.find((m) => m.id === id)?.title)).then(() => toast({ text: "Copied." })); return; }
    if (command || e.altKey) return;
    const by = ({ ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1], PageDown: [Math.floor(scroll.height / ROW) - 2, 0], PageUp: [2 - Math.floor(scroll.height / ROW), 0] } as Record<string, [number, number]>)[k];
    if (by) { stop(); const n = at ? at.r + by[0] : 0; if (e.shiftKey && by[0] && at) { pick(at.r, true); pick(Math.min(Math.max(n, 0), list.length - 1), true); } move(n, at ? at.c + by[1] : 0); if (openId && by[0] && list[Math.min(Math.max(n, 0), list.length - 1)]) onOpen(list[Math.min(Math.max(n, 0), list.length - 1)]!); return; }
    if (k === "Escape") { if (count) { stop(); onSelect([]); } return; }
    if (keys?.[k] && !can(c ?? undefined)) { stop(); keys[k](); return; }
    if (k === "/" && keys?.["/"]) { stop(); keys["/"](); return; }
    if (!r || !c || !at) return;
    if (k === " ") { stop(); onOpen(r); } else if (k === "Enter" || k === "F2") { stop(); if (!can(c)) onOpen(r); else if (c.type === "yes") save(r, c, get(r, c.key) !== true); else setEditing({}); }
    else if (k === "Backspace" || k === "Delete") { if (can(c) && !blank(get(r, c.key))) { stop(); void apply([{ id: r.id, key: c.key, value: ["emails", "phones", "choices"].includes(c.type) ? [] : c.type === "yes" ? false : null }], `Emptied ${c.title.toLowerCase()} for ${name(r)}.`); } }
    else if (k.toLowerCase() === "x" && e.shiftKey === false && !["text", "link", "long"].includes(c.type)) { stop(); pick(at.r, !is(r.id)); }
    else if (k.length === 1 && can(c) && ["text", "number", "money", "link", "rating"].includes(c.type)) { stop(); setEditing({ start: k }); }
  };
  const sorted = (c: TableColumn<R>) => view.sort?.field === (c.sort || c.key);
  const head = (c: TableColumn<R>): Choice[] => [
    ...(c.sort || (c.sort !== false && c.type !== "custom") ? [{ title: right(c.type) || c.type === "rating" ? "Smallest first" : c.type === "date" || c.type === "time" ? "Oldest first" : "Sort A to Z", icon: "arrow-up" as const, on: sorted(c) && !view.sort!.down, onClick: () => onView({ sort: { field: c.sort || c.key, down: false } }) }, { title: right(c.type) || c.type === "rating" ? "Largest first" : c.type === "date" || c.type === "time" ? "Newest first" : "Sort Z to A", icon: "arrow-down" as const, on: sorted(c) && view.sort!.down, onClick: () => onView({ sort: { field: c.sort || c.key, down: true } }) }, null] : []),
    ...(onFilter && c.type !== "custom" ? [{ title: "Filter by this", icon: "filter" as const, onClick: () => onFilter(c.key) }] : []),
    { title: "Make wider", icon: "arrow-right", onClick: () => onView({ widths: { ...view.widths, [c.key]: Math.min(480, width(c) + 60) } }) }, { title: "Make narrower", icon: "arrow-left", onClick: () => onView({ widths: { ...view.widths, [c.key]: Math.max(72, width(c) - 60) } }) },
    ...(onHide && c.key !== cols[0]?.key ? [{ title: "Hide", icon: "eye-slash" as const, onClick: () => onHide(c.key) }] : []),
  ];
  const sum = (c: TableColumn<R>): Shown | null => { if (c.sum === null || !right(c.type)) return null; const whole = totals?.[c.key], part = list.reduce((n, r) => { const v = get(r, c.key); return n + (isMoney(v) ? v.amount : Number(v) || 0); }, 0); if (whole === undefined && more) return null; const n = whole ?? part, money = list.map((r) => get(r, c.key)).find(isMoney); return { n, text: c.type === "money" ? cash(n, money?.currency) : n.toLocaleString() }; };
  const size = cols.reduce((n, c) => n + width(c), 36), none = rows !== undefined && !rows.length && !error, filtered = view.filter.rules.length > 0;

  if (none && !filtered && !more) return <div className="min-h-0 flex-1 overflow-y-auto">{empty}</div>;
  const bar = count > 0 && actions && <div className="pointer-events-none absolute inset-x-3 bottom-11 z-20 flex justify-center"><div role="toolbar" aria-label={`${count} selected`} className="toast pointer-events-auto flex min-h-11 flex-wrap items-center gap-2 rounded-control bg-lime-ink px-3 py-1.5 text-white shadow-lg"><span className="mr-1 font-medium tabular-nums">{count.toLocaleString()} selected</span>{actions(count)}<button type="button" onClick={() => { onSelect([]); setPicking(false); }} className="rounded-tiny px-1.5 opacity-80 hover:opacity-100">Clear</button></div></div>;
  const foot = <div className="flex h-8 shrink-0 items-center border-t border-line-2 bg-surface-2 px-3 text-meta tabular-nums text-fg-2">{total === undefined ? "" : `${total.toLocaleString()} ${total === 1 ? things[0] : things[1]}`}</div>;
  if (narrow) return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {error && <div className="p-3"><Notice text={error} /></div>}
      {Boolean(actions) && <div className="flex justify-end border-b border-line px-3 py-1"><Button size="small" kind="ghost" onClick={() => { setPicking(!picking); onSelect([]); }}>{picking ? "Done" : "Select"}</Button></div>}
      <div ref={box} onScroll={(e) => setScroll({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })} className="relative min-h-0 flex-1 overflow-y-auto">
        {rows === undefined && !error && <div className="p-4"><Waiting text={`Loading ${things[1]}`} /></div>}{none && <Nothing onClear={() => onView({ filter: { match: "all", rules: [] } })} />}
        <ul aria-label={label} style={{ height: list.length * 60 }} className="relative">{list.slice(from, to).map((r, i) => <li key={r.id} style={{ top: (from + i) * 60 }} className={cx("absolute inset-x-0 flex h-15 items-center border-b border-line px-3", is(r.id) && count > 0 && "bg-lime-soft")}>{picking && <Box label={`Select ${name(r)}`} on={is(r.id)} onChange={(v) => pick(from + i, v)} />}<button type="button" onClick={() => (picking ? pick(from + i, !is(r.id)) : onOpen(r))} className="min-w-0 flex-1 text-left"><span className="block truncate font-medium">{cols[0]?.cell && !nameOf ? cols[0].cell(r) : name(r)}</span><span className="block truncate text-meta text-fg-2">{brief ? brief(r) : cols.slice(1).filter((c) => c.type !== "custom").map((c) => words(shape(c), get(r, c.key), (id) => members?.find((m) => m.id === id)?.title)).filter(Boolean).slice(0, 2).join(" · ")}</span></button></li>)}</ul>
        {more && rows && <div className="p-3"><Waiting text={`Loading more ${things[1]}`} /></div>}
      </div>{bar}{foot}
    </div>
  );
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {error && <div className="p-3"><Notice text={error} /></div>}
      <div ref={box} role="grid" aria-label={label} aria-rowcount={(total ?? list.length) + 1} aria-colcount={cols.length + 1} aria-activedescendant={at ? `cell-${at.r}-${at.c}` : undefined} tabIndex={0} onKeyDown={key} onFocus={(e) => { if (e.target === e.currentTarget && !at && list.length && e.currentTarget.matches(":focus-visible")) setAt({ r: 0, c: 0 }); }}
        onPaste={(e) => { if (editing || !at || (e.target instanceof HTMLElement && e.target.matches("input,textarea"))) return; e.preventDefault(); paste(e.clipboardData.getData("text/plain")); }} onScroll={(e) => setScroll({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })} className="relative min-h-0 flex-1 overflow-auto outline-none">
        <div role="row" aria-rowindex={1} className="sticky top-0 z-10 flex h-8 min-w-full border-b border-line-2 bg-surface-2 text-meta font-medium text-fg-2" style={{ width: size }}>
          <span role="columnheader" className="sticky left-0 z-10 grid w-9 shrink-0 place-items-center bg-surface-2">{actions && <Box label={`Select all ${things[1]} on screen`} on={all || (list.length > 0 && count >= list.length)} mixed={!all && count > 0 && count < list.length} onChange={(v) => onSelect(v ? list.map((r) => r.id) : [])} />}</span>
          {cols.map((c, n) => (
            <span key={c.key} role="columnheader" aria-sort={sorted(c) ? (view.sort!.down ? "descending" : "ascending") : undefined} style={{ width: width(c), ...(n === 0 ? { left: 36 } : {}) }} className={cx("relative flex shrink-0 items-center", n === 0 && "sticky z-10 border-r border-line bg-surface-2")}>
              <Menu align="start" trigger={<button type="button" className={cx("flex h-full min-w-0 flex-1 items-center gap-1.5 px-3 outline-offset-[-2px] hover:text-fg", right(c.type) && "justify-end")}><span className="truncate">{c.title}</span>{sorted(c) && <Icon name={view.sort!.down ? "arrow-down" : "arrow-up"} size={9} />}</button>} items={head(c)} />
              <span aria-hidden onPointerDown={(e) => { e.preventDefault(); const x = e.clientX - width(c), el = e.currentTarget; el.setPointerCapture(e.pointerId); const to = (ev: PointerEvent) => Math.min(480, Math.max(72, ev.clientX - x)), go = (ev: PointerEvent) => setSizes((s) => ({ ...s, [c.key]: to(ev) })), end = (ev: PointerEvent) => { el.removeEventListener("pointermove", go); el.removeEventListener("pointerup", end); onView({ widths: { ...view.widths, [c.key]: to(ev) } }); setSizes((s) => { const { [c.key]: _, ...rest } = s; return rest; }); }; el.addEventListener("pointermove", go); el.addEventListener("pointerup", end); }} className="absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize hover:bg-line-3" />
            </span>
          ))}
        </div>
        {!all && actions && list.length > 0 && count >= list.length && total !== undefined && total > count && <div className="sticky left-0 flex h-8 items-center gap-1.5 border-b border-line bg-lime-soft px-3 text-meta" style={{ width: scroll.height ? box.current?.clientWidth : undefined }}>All {count.toLocaleString()} on screen are selected.<button type="button" onClick={() => onSelect("all")} className="rounded-tiny font-medium text-sage underline underline-offset-2">Select all {total.toLocaleString()} that match</button></div>}
        {rows === undefined && !error && <div className="max-w-80 p-6"><Waiting text={`Loading ${things[1]}`} /></div>}{none && <Nothing onClear={() => onView({ filter: { match: "all", rules: [] } })} />}
        <div role="rowgroup" style={{ height: list.length * ROW, width: size }} className="relative min-w-full">
          {list.slice(from, to).map((r, i) => {
            const n = from + i, on = is(r.id) && count > 0, tone = on ? "bg-lime-soft" : openId === r.id ? "bg-surface-2" : "bg-surface group-hover:bg-surface-2";
            return (
              <div key={r.id} role="row" aria-rowindex={n + 2} aria-selected={on} style={{ top: n * ROW }} className={cx("group absolute flex h-9 min-w-full border-b border-line", tone)}>
                <span role="gridcell" className={cx("sticky left-0 z-5 grid w-9 shrink-0 place-items-center", tone)}>{actions && <Box label={`Select ${name(r)}`} on={on} onChange={(v, e) => pick(n, v, e.shiftKey)} />}</span>
                {cols.map((c, j) => {
                  const active = at?.r === n && at.c === j, edit = active && editing && can(c), v = c.type === "custom" ? undefined : get(r, c.key);
                  return (
                    <span key={c.key} id={`cell-${n}-${j}`} role="gridcell" aria-readonly={!can(c)} title={c.type === "long" || c.type === "text" ? String(v ?? "") || undefined : active && !can(c) && onEdit ? (readOnly ?? undefined) : undefined} style={{ width: width(c), ...(j === 0 ? { left: 36 } : {}) }}
                      onClick={() => { if (active && !editing && can(c)) { if (c.type === "yes") save(r, c, v !== true); else setEditing({}); } else { setEditing(null); setAt({ r: n, c: j }); box.current?.focus({ preventScroll: true }); } }} onDoubleClick={() => { if (!can(c)) onOpen(r); }}
                      className={cx("flex min-w-0 shrink-0 items-center", edit ? "p-0.5" : "px-3", j === 0 && cx("sticky z-5 gap-2 border-r border-line font-medium", tone), right(c.type) && "justify-end", active && "shadow-[inset_0_0_0_2px_var(--sage)]")}>
                      {edit ? <EditValue field={shape(c)} value={v} start={editing.start} onSave={(x, then) => save(r, c, x, then)} onCancel={() => { setEditing(null); box.current?.focus({ preventScroll: true }); }} /> : <>{c.cell ? c.cell(r) : <ShowValue field={shape(c)} value={v} />}{j === 0 && <button type="button" tabIndex={-1} onClick={(e) => { e.stopPropagation(); onOpen(r); }} className="ml-auto hidden h-6 shrink-0 items-center rounded-chip border border-line-2 bg-surface px-1.5 text-caption text-fg-2 hover:text-fg group-hover:flex">Open</button>}</>}
                    </span>
                  );
                })}
              </div>
            );
          })}
        </div>
        {more && rows && <div className="sticky left-0 w-80 p-3"><Waiting text={`Loading more ${things[1]}`} /></div>}
      </div>
      {bar}
      <div className="flex h-8 shrink-0 items-center overflow-hidden border-t border-line-2 bg-surface-2 text-meta tabular-nums text-fg-2"><span className="shrink-0 px-3">{total === undefined ? "" : `${total.toLocaleString()} ${total === 1 ? things[0] : things[1]}`}</span>{cols.map((c) => { const s = sum(c); return s && <span key={c.key} className="shrink-0 border-l border-line px-3">{c.title}: <span className="text-fg">{s.text}</span></span>; })}</div>
      <Confirm open={Boolean(asks)} title={`Replace ${asks?.edits.length.toLocaleString()} values?`} text="You can undo this." actions={[{ title: "Replace them", onClick: () => { if (asks) void pasted(asks.edits, asks.bad); } }]} onClose={() => setAsks(null)} />
    </div>
  );
}
const Nothing = ({ onClear }: { onClear: () => void }) => <div className="sticky left-0 flex flex-col items-center gap-2 p-10 text-center"><p className="text-fg-2">Nothing matches these filters.</p><Button onClick={onClear}>Clear filters</Button></div>;
