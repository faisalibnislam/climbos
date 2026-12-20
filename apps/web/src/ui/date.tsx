"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { asDate, firstDay, iso, plus, plusMonths, readDay, readTime, showDay, showTime, today } from "@/lib/dates";
import { Button, Check, cx, frame, Icon, IconButton, Popover } from "./kit";
import { Combobox } from "./combobox";

const monthName = (day: string) => new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" }).format(asDate(day));
/** One month. Arrows move by a day or a week, Page Up and Down by a month. */
export function Month({ at, value, onPick, min, max, range, onMove, focus }: { /** Any day in it. */ at: string; value: string | null; onPick: (day: string) => void; min?: string; max?: string; range?: { from: string; to: string } | null; onMove?: (day: string) => void; focus?: boolean }) {
  const start = `${at.slice(0, 7)}-01`, first = firstDay(), [on, setOn] = useState(value ?? at), box = useRef<HTMLDivElement>(null), moved = useRef(Boolean(focus)), now = today();
  const days = useMemo(() => { const lead = (asDate(start).getDay() - first + 7) % 7; return Array.from({ length: 42 }, (_, n) => plus(start, n - lead)).filter((d, n, all) => Math.floor(n / 7) < Math.ceil((all.findLastIndex((x) => x.startsWith(at.slice(0, 7))) + 1) / 7)); }, [start, first, at]);
  const here = on.startsWith(at.slice(0, 7)) ? on : start, off = (d: string) => Boolean((min && d < min) || (max && d > max));
  useEffect(() => { if (moved.current) box.current?.querySelector<HTMLElement>("[tabindex='0']")?.focus(); }, [here, at]);
  const go = (d: string) => { moved.current = true; setOn(d); if (!d.startsWith(at.slice(0, 7))) onMove?.(d); };
  return (
    <div ref={box} role="grid" aria-label={monthName(at)} onKeyDown={(e) => {
      const dow = (asDate(here).getDay() - first + 7) % 7, to = { ArrowLeft: plus(here, -1), ArrowRight: plus(here, 1), ArrowUp: plus(here, -7), ArrowDown: plus(here, 7), PageUp: plusMonths(here, -1), PageDown: plusMonths(here, 1), Home: plus(here, -dow), End: plus(here, 6 - dow) }[e.key];
      if (to) { e.preventDefault(); go(to); }
    }}>
      <div role="row" className="grid grid-cols-7">{days.slice(0, 7).map((d) => <span key={d} role="columnheader" className="grid h-7 w-8 place-items-center text-caption text-fg-3">{new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(asDate(d)).slice(0, 2)}</span>)}</div>
      {Array.from({ length: days.length / 7 }, (_, w) => (
        <div key={w} role="row" className="grid grid-cols-7">{days.slice(w * 7, w * 7 + 7).map((d) => {
          const chosen = d === value || d === range?.from || d === range?.to, inside = range && d > range.from && d < range.to, out = !d.startsWith(at.slice(0, 7));
          return <span key={d} role="gridcell" aria-selected={chosen || undefined}><button type="button" tabIndex={d === here ? 0 : -1} disabled={off(d)} aria-label={showDay(d, true)} onClick={() => onPick(d)} className={cx("grid size-8 place-items-center rounded-chip tabular-nums disabled:text-fg-3 max-sm:size-11", chosen ? "bg-leaf font-medium text-white" : inside ? "bg-lime-soft" : "hover:bg-hover", out && !chosen && "text-fg-3", d === now && !chosen && "ring-1 ring-inset ring-line-3")}>{Number(d.slice(8))}</button></span>;
        })}</div>
      ))}
    </div>
  );
}
function Calendar(p: { value: string | null; onPick: (d: string) => void; min?: string; max?: string }) {
  const [at, setAt] = useState(p.value ?? today());
  return (
    <div className="w-56 max-sm:w-auto"><div className="flex items-center justify-between pb-1 pl-2"><span className="font-medium">{monthName(at)}</span><span className="flex"><IconButton name="chevron-left" title="Month before" kind="ghost" onClick={() => setAt(plusMonths(at, -1))} /><IconButton name="chevron-right" title="Next month" kind="ghost" onClick={() => setAt(plusMonths(at, 1))} /></span></div><Month at={at} onMove={setAt} {...p} /></div>
  );
}

/** Type "20 Dec", "tomorrow" or "+3d", or choose from the month. */
export function DateField({ label, value, onChange, min, max, quick = "none", className, open: first, disabled, onClose }: { label: string; value: string | null; onChange: (v: string | null) => void; min?: string; max?: string; quick?: "future" | "past" | "none"; className?: string; open?: boolean; disabled?: boolean; onClose?: () => void }) {
  const [typed, setTyped] = useState<string | null>(null), [open, setOpen] = useState(Boolean(first)), box = useRef<HTMLDivElement>(null), now = today(), read = typed === null ? null : readDay(typed), bad = typed?.trim() ? !read || Boolean((min && read < min) || (max && read > max)) : false;
  const next = plus(now, ((8 - asDate(now).getDay()) % 7) || 7);
  const picks: [string, string | null][] = quick === "future" ? [["Today", now], ["Tomorrow", plus(now, 1)], ["Next Monday", next], ["In a week", plus(now, 7)], ["In a month", plusMonths(now, 1)], ["No date", null]] : quick === "past" ? [["Today", now], ["Yesterday", plus(now, -1)], ["A week ago", plus(now, -7)], ["A month ago", plusMonths(now, -1)]] : [];
  const shut = (o: boolean) => { setOpen(o); if (!o) onClose?.(); }, pick = (d: string | null) => { onChange(d); setTyped(null); shut(false); };
  const done = () => { if (typed === null) return; if (!typed.trim()) { if (value) onChange(null); setTyped(null); } else if (!bad && read) { if (read !== value) onChange(read); setTyped(null); } };
  return (
    <div ref={box} className={cx("relative", className ?? "w-35")}>
      <input aria-label={label} aria-invalid={bad || undefined} disabled={disabled} autoFocus={first} placeholder="Any date" value={typed ?? (value ? showDay(value) : "")} onFocus={(e) => e.target.select()} onChange={(e) => setTyped(e.target.value)} onBlur={(e) => { if (!box.current?.contains(e.relatedTarget)) done(); }}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); done(); if (!bad) shut(false); } if (e.key === "ArrowDown") { e.preventDefault(); shut(true); } if (e.key === "Escape" && typed !== null) { e.stopPropagation(); setTyped(null); } }} autoComplete="off" className={cx(frame, "h-8 !pr-8 tabular-nums", bad && "!border-red")} />
      <button type="button" tabIndex={-1} disabled={disabled} aria-label={`Open the calendar for ${label}`} onClick={() => shut(!open)} className="absolute right-1 top-1 grid size-6 place-items-center rounded-tiny text-fg-3 hover:bg-hover hover:text-fg"><Icon name="calendar" size={13} /></button>
      {typed?.trim() && <p role="status" className={cx("absolute left-0 top-full z-10 mt-1 whitespace-nowrap rounded-chip bg-surface px-1.5 text-meta shadow-md", bad ? "text-red" : "text-fg-2")}>{bad ? (read ? "That day can’t be chosen" : "Type a date such as 20 Dec") : showDay(read!, true)}</p>}
      <Popover label={label} open={open} onOpenChange={shut} anchor={box} width={picks.length ? 384 : 248}><div className="flex gap-3 max-sm:flex-col">{picks.length > 0 && <div className="flex w-30 shrink-0 flex-col max-sm:w-auto max-sm:flex-row max-sm:flex-wrap">{picks.map(([t, d]) => <button key={t} type="button" disabled={Boolean(d && ((min && d < min) || (max && d > max)))} onClick={() => pick(d)} className="h-8 rounded-chip px-2 text-left hover:bg-hover disabled:opacity-45">{t}</button>)}</div>}<Calendar value={value} onPick={pick} min={min} max={max} /></div></Popover>
    </div>
  );
}
export function TimeField({ label, value, onChange, step = 30, className }: { label: string; value: string | null; onChange: (v: string | null) => void; step?: 15 | 30; className?: string }) {
  const [text, setText] = useState(""), typed = readTime(text), all = useMemo(() => Array.from({ length: 1440 / step }, (_, n) => `${String(Math.floor((n * step) / 60)).padStart(2, "0")}:${String((n * step) % 60).padStart(2, "0")}`), [step]);
  const list = typed ? [typed, ...all.filter((t) => t !== typed && t.startsWith(typed.slice(0, 2)))] : all;
  return <Combobox label={label} value={value} shown={value ? { id: value, title: showTime(value) } : undefined} options={list.map((t) => ({ id: t, title: showTime(t) }))} onSearch={setText} onChange={onChange} placeholder="Time" className={className ?? "w-28"} />;
}

export type Range = { from: string; to: string; preset?: string };
export const PRESETS = ["Today", "Last 7 days", "Last 30 days", "This month", "Last month", "This quarter", "This year"] as const;
export function preset(name: string, now = today()): Range {
  const m = `${now.slice(0, 7)}-01`, last = plusMonths(m, -1), q = `${now.slice(0, 5)}${String(Math.floor((Number(now.slice(5, 7)) - 1) / 3) * 3 + 1).padStart(2, "0")}-01`;
  const from = ({ Today: now, "Last 7 days": plus(now, -6), "Last 30 days": plus(now, -29), "This month": m, "Last month": last, "This quarter": q, "This year": `${now.slice(0, 4)}-01-01` } as Record<string, string>)[name] ?? plus(now, -29);
  return { from, to: name === "Last month" ? plus(m, -1) : now, preset: name };
}
export function DateRange({ label, value, onChange, compare, onCompare }: { label: string; value: Range; onChange: (v: Range) => void; compare?: boolean; onCompare?: (on: boolean) => void }) {
  const [at, setAt] = useState(value.to), [from, setFrom] = useState<string | null>(null), now = today();
  return (
    <Popover label={label} width={404} align="end" trigger={<Button icon="calendar">{value.preset ?? `${showDay(value.from)} to ${showDay(value.to)}`}</Button>}>
      {(close) => (
        <div className="flex gap-3 max-sm:flex-col">
          <div className="flex w-32 shrink-0 flex-col max-sm:w-auto">{PRESETS.map((t) => <button key={t} type="button" onClick={() => { onChange(preset(t)); setFrom(null); close(); }} className={cx("h-8 rounded-chip px-2 text-left hover:bg-hover", value.preset === t && "bg-press font-medium")}>{t}</button>)}</div>
          <div>
            <div className="flex items-center justify-between pb-1 pl-2"><span className="font-medium">{monthName(at)}</span><span className="flex"><IconButton name="chevron-left" title="Month before" kind="ghost" onClick={() => setAt(plusMonths(at, -1))} /><IconButton name="chevron-right" title="Next month" kind="ghost" onClick={() => setAt(plusMonths(at, 1))} /></span></div>
            <Month at={at} max={now} onMove={setAt} value={from} range={from ? null : value} onPick={(d) => { if (!from) { setFrom(d); return; } const [a, b] = d < from ? [d, from] : [from, d]; setFrom(null); onChange({ from: a, to: b }); close(); }} />
            <p className="px-2 pt-1 text-meta text-fg-2">{from ? `From ${showDay(from)}. Now choose the last day.` : "Choose the first day, then the last."}</p>
            {onCompare && <div className="px-2 pt-2"><Check label="Compare with the period before" on={Boolean(compare)} onChange={onCompare} /></div>}
          </div>
        </div>
      )}
    </Popover>
  );
}
export { iso };
