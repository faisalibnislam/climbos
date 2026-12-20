"use client";
// The five charts climbOS uses. Each has a question for a title, a sentence for a screen reader and its numbers as a table. Colours say which part a number belongs to, never good or bad.
import Link from "next/link";
import { useId, useRef, useState, type ReactNode } from "react";
import { cx, IconButton, Menu } from "./kit";

export type Part = "customers" | "deals" | "marketing" | "incoming" | "website" | "other";
export const partColor = (p: Part) => `var(--part-${p})`;
const plain = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 1 });

/** A frame with the question, and a switch to the same numbers as a table. */
export function Chart({ title, note, summary, head, rows, children, empty, action }: { title: string; note?: ReactNode; /** "Clicks each week: 312 this week, up from 280" */ summary: string; head: string[]; rows: (string | number)[][]; children: ReactNode; /** Said in place of the chart. */ empty?: string | false; action?: ReactNode }) {
  const [table, setTable] = useState(false);
  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-card border border-line-2 bg-surface p-4">
      <div className="flex min-h-7 items-start justify-between gap-2"><div className="min-w-0"><h3 className="font-medium">{title}</h3>{note && <p className="text-meta text-fg-2">{note}</p>}</div><div className="flex items-center gap-1">{action}{!empty && <Menu trigger={<IconButton name="ellipsis" title="More" kind="ghost" />} items={[{ title: table ? "Show as a chart" : "Show as a table", icon: table ? "chart-simple" : "table", onClick: () => setTable(!table) }]} />}</div></div>
      {empty ? <p className="py-6 text-center text-fg-2">{empty}</p> : table ? (
        <div className="max-h-80 overflow-auto"><table className="w-full"><thead><tr className="border-b border-line-2 text-left text-meta text-fg-2">{head.map((h, i) => <th key={h} className={cx("py-1.5 pr-3 font-medium", i > 0 && "text-right")}>{h}</th>)}</tr></thead><tbody>{rows.map((r, n) => <tr key={n} className="border-b border-line last:border-0">{r.map((c, i) => <td key={i} className={cx("py-1.5 pr-3", i > 0 && "text-right tabular-nums")}>{typeof c === "number" ? plain(c) : c}</td>)}</tr>)}</tbody></table></div>
      ) : <div role="group" aria-label={summary}>{children}</div>}
    </section>
  );
}

/** One number and how it moved. `good` says which way is better. */
export function Stat({ label, value, was, now, good = "none", note, href }: { label: string; /** As shown: "$1,240" */ value: string; now?: number; /** The period before. */ was?: number | null; good?: "up" | "down" | "none"; note?: ReactNode; href?: string }) {
  const change = now !== undefined && was != null ? now - was : null, tone = !change || good === "none" ? "text-fg-2" : (change > 0) === (good === "up") ? "text-sage" : "text-red", share = change !== null && was ? Math.round((Math.abs(change) / Math.abs(was)) * 100) : null;
  const inside = <><p className="text-meta text-fg-2">{label}</p><p className="text-figure tabular-nums">{value}</p>{change !== null && <p className={cx("text-meta", tone)}>{change === 0 ? "Same as the period before" : <><span aria-hidden>{change > 0 ? "▲" : "▼"} {plain(Math.abs(change))}{share !== null && was! >= 10 ? ` (${share}%)` : ""}</span><span className="sr-only">{`${change > 0 ? "up" : "down"} ${plain(Math.abs(change))} from the period before`}</span></>}</p>}{note && <p className="text-meta text-fg-2">{note}</p>}</>, box = "flex min-w-0 flex-col gap-0.5 rounded-card border border-line-2 bg-surface p-4";
  return href ? <Link href={href} className={cx(box, "hover:border-line-3")}>{inside}</Link> : <div className={box}>{inside}</div>;
}

export type Bar = { id: string; label: string; value: number; /** As shown. */ text?: string; part?: Part; href?: string; note?: string };
const Track = ({ b, most }: { b: Bar; most: number }) => {
  const inside = <><span className="truncate" title={b.label}>{b.label}</span><span className="h-4"><span className="block h-full rounded-r-tiny" style={{ width: `${most ? Math.max(b.value > 0 ? 0.8 : 0, (b.value / most) * 100) : 0}%`, background: partColor(b.part ?? "website") }} /></span><span className="text-right tabular-nums">{b.text ?? plain(b.value)}{b.note && <span className="ml-1.5 text-meta text-fg-2">{b.note}</span>}</span></>;
  const look = "grid h-7 grid-cols-[minmax(5rem,11.25rem)_minmax(3rem,1fr)_auto] items-center gap-3 rounded-tiny px-1";
  return b.href ? <Link href={b.href} className={cx(look, "hover:bg-hover")}>{inside}</Link> : <div className={look}>{inside}</div>;
};
/** Which is biggest. Sorted, eight at a time. */
export function Bars({ bars, sorted }: { bars: Bar[]; /** Already in the order that matters, such as 1 to 5 stars. */ sorted?: boolean }) {
  const [all, setAll] = useState(false), list = sorted ? bars : [...bars].sort((a, b) => b.value - a.value), most = Math.max(0, ...list.map((b) => b.value));
  return <div className="flex flex-col gap-0.5">{(all ? list : list.slice(0, 8)).map((b) => <Track key={b.id} b={b} most={most} />)}{list.length > 8 && <button type="button" onClick={() => setAll(!all)} className="self-start rounded-tiny px-1 pt-1 text-meta text-sage hover:underline">{all ? "Show fewer" : `Show all ${list.length}`}</button>}</div>;
}
const share = (n: number, of: number) => { const p = (n / of) * 100; return p > 0 && p < 1 ? `${p.toFixed(1)}%` : `${Math.round(p)}%`; };
/** Where people drop off, in the given order, with the share that went on between steps. */
export function Funnel({ steps, apart }: { steps: Bar[]; /** The steps count different people, so nobody “went on”. */ apart?: boolean }) {
  const most = Math.max(0, ...steps.map((b) => b.value));
  return <div className="flex flex-col">{steps.map((b, i) => { const before = steps[i - 1]; return <div key={b.id}>{before && <p className="py-0.5 pl-1 text-meta text-fg-2"><span aria-hidden>↓ </span>{apart ? (before.value <= 0 ? "" : b.value > before.value ? "More than the step before" : `${share(b.value, before.value)} as many`) : before.value > 0 ? `${Math.min(100, Math.round((b.value / before.value) * 100))}% went on` : "Nobody to go on"}</p>}<Track b={b} most={most} /></div>; })}</div>;
}
/** What one thing is made of. */
export function Split({ parts }: { parts: { id: string; label: string; value: number; color: string }[] }) {
  const total = parts.reduce((n, p) => n + p.value, 0);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex h-1.5 gap-0.5">{parts.filter((p) => p.value > 0).map((p) => <span key={p.id} className="min-w-1 rounded-full" style={{ flexGrow: p.value, flexBasis: 0, background: p.color }} />)}{!total && <span className="flex-1 rounded-full bg-press" />}</div>
      <ul className="flex flex-col gap-1.5">{parts.map((p) => <li key={p.id} className="flex items-center gap-2"><span aria-hidden className="size-2 rounded-full" style={{ background: p.color }} /><span className="flex-1 truncate">{p.label}</span><span className="tabular-nums">{plain(p.value)}</span><span className="w-10 text-right text-meta tabular-nums text-fg-2">{total ? `${Math.round((p.value / total) * 100)}%` : ""}</span></li>)}</ul>
    </div>
  );
}

/** A round number at or above the highest value, so gridlines land on numbers people read. */
export function nice(most: number) { if (most <= 0) return 4; const p = 10 ** Math.floor(Math.log10(most)), n = most / p, top = (n <= 1 ? 1 : n <= 1.5 ? 1.5 : n <= 2 ? 2 : n <= 3 ? 3 : n <= 5 ? 5 : n <= 8 ? 8 : 10) * p; return most >= 1 && top < 4 ? 4 : top; }
export type Series = { id: string; label: string; part: Part; values: number[] };
/** How it changed over time. At most four lines on one scale. `before` is the period before, dashed. */
export function Line({ labels, series, before, say = plain }: { /** One for each point: "14 Dec" */ labels: string[]; series: Series[]; before?: number[]; /** How a value is written. */ say?: (n: number) => string }) {
  const box = useRef<HTMLDivElement>(null), [at, setAt] = useState<number | null>(null), id = useId(), W = 600, H = 168, n = labels.length, shown = series.slice(0, 4), top = nice(Math.max(0, ...shown.flatMap((s) => s.values), ...(before ?? []))), x = (i: number) => (n < 2 ? W / 2 : (i / (n - 1)) * W), y = (v: number) => H - (v / top) * H, path = (v: number[]) => v.map((k, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(k).toFixed(1)}`).join(""), many = Math.max(1, Math.ceil(n / 6));
  const move = (clientX: number) => { const r = box.current?.getBoundingClientRect(); if (r && n) setAt(Math.max(0, Math.min(n - 1, Math.round(((clientX - r.left) / r.width) * (n - 1))))); };
  return (
    <div className="flex flex-col gap-2">
      {(shown.length > 1 || before) && <ul className="flex flex-wrap gap-x-4 gap-y-1 text-meta">{shown.map((s) => <li key={s.id} className="flex items-center gap-1.5"><span aria-hidden className="h-0.5 w-3 rounded-full" style={{ background: partColor(s.part) }} />{s.label}</li>)}{before && <li className="flex items-center gap-1.5 text-fg-2"><span aria-hidden className="w-3 border-t border-dashed border-fg-3" />The period before</li>}</ul>}
      <div className="flex gap-2">
        <div aria-hidden className="flex h-[168px] w-auto shrink-0 flex-col justify-between text-right text-caption tabular-nums text-fg-3"><span className="-translate-y-1.5">{say(top)}</span><span>{say(top / 2)}</span><span className="translate-y-1.5">{say(0)}</span></div>
        <div className="min-w-0 flex-1">
          <div ref={box} role="slider" tabIndex={0} aria-label={`${shown.map((s) => s.label).join(", ")} over time`} aria-valuemin={0} aria-valuemax={Math.max(0, n - 1)} aria-valuenow={at ?? n - 1} aria-valuetext={n ? `${labels[at ?? n - 1]}: ${shown.map((s) => `${s.label} ${say(s.values[at ?? n - 1] ?? 0)}`).join(", ")}` : ""}
            onPointerMove={(e) => move(e.clientX)} onPointerLeave={() => setAt(null)} onFocus={() => setAt((o) => o ?? n - 1)} onBlur={() => setAt(null)} onKeyDown={(e) => { const d = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0; if (d) { e.preventDefault(); setAt((o) => Math.max(0, Math.min(n - 1, (o ?? n - 1) + d))); } }} className="relative h-[168px] rounded-tiny">
            <svg aria-hidden viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible">
              {[0, 0.5, 1].map((g) => <line key={g} x1={0} x2={W} y1={H * g} y2={H * g} stroke="var(--line-2)" vectorEffect="non-scaling-stroke" />)}
              {shown.length === 1 && n > 1 && <path key={`${id}a`} d={`${path(shown[0]!.values)}L${W} ${H}L0 ${H}Z`} fill={partColor(shown[0]!.part)} opacity={0.08} />}
              {before && <path d={path(before)} fill="none" stroke="var(--fg-3)" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />}
              {shown.map((s) => <path key={s.id} d={path(s.values)} fill="none" stroke={partColor(s.part)} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />)}
              {at !== null && <line x1={x(at)} x2={x(at)} y1={0} y2={H} stroke="var(--line-3)" vectorEffect="non-scaling-stroke" />}
            </svg>
            {at !== null && shown.map((s) => <span key={s.id} aria-hidden className="absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-surface" style={{ left: `${(x(at) / W) * 100}%`, top: y(s.values[at] ?? 0), background: partColor(s.part) }} />)}
            {at !== null && <div aria-hidden className={cx("pointer-events-none absolute top-0 z-10 w-max max-w-56 rounded-control border border-line-2 bg-surface px-2.5 py-1.5 text-meta shadow-md", x(at) > W / 2 ? "-translate-x-[calc(100%+10px)]" : "translate-x-2.5")} style={{ left: `${(x(at) / W) * 100}%` }}><p className="text-fg-2">{labels[at]}</p>{shown.map((s) => <p key={s.id} className="flex items-center gap-1.5"><span className="h-0.5 w-3 rounded-full" style={{ background: partColor(s.part) }} /><span className="font-medium tabular-nums">{say(s.values[at] ?? 0)}</span>{shown.length > 1 && <span className="text-fg-2">{s.label}</span>}</p>)}{before && <p className="text-fg-2">Before: <span className="tabular-nums">{say(before[at] ?? 0)}</span></p>}</div>}
          </div>
          <div aria-hidden className="relative mt-2 h-4 text-caption text-fg-3">{labels.map((l, i) => i % many === 0 && (i + many / 2 < n || i === 0) ? <span key={i} className={cx("absolute whitespace-nowrap", i === n - 1 && n > 1 ? "-translate-x-full" : i > 0 && "-translate-x-1/2")} style={{ left: `${(x(i) / W) * 100}%` }}>{l}</span> : null)}</div>
        </div>
      </div>
    </div>
  );
}
