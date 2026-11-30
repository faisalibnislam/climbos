// The app's charts (no chart library), drawn on the server. One style for all
// of them (DESIGN.md Data visualisation): hairline gridlines, axis labels as
// real text (caption size, fg-2) so they stay readable at every width, the
// main series in leaf with a lime wash, the comparison dashed in fg-3, and a
// custom tooltip (ChartHover) instead of title= bubbles. Colours are theme
// tokens, so light and dark both work; the main line is leaf deepened towards
// sage so it clears 3:1 against the surface. Nothing animates.

import type { CSSProperties, ReactNode } from "react";
import { ChartHover, type ChartTip } from "./chart-hover";
import { niceScale, nothingToDraw, tickLabels, toPercent, xLabelIndices, type Scale } from "./chart-scale";

export const CHART = {
  line: "var(--chart-line)",
  area: "var(--lime-soft)",
  comparison: "var(--fg-3)",
  actual: "var(--fg-2)",
  band80: "color-mix(in oklab, var(--lime) 50%, transparent)",
  band95: "var(--lime-soft)",
  good: "var(--chart-line)",
  neutral: "color-mix(in oklab, var(--fg-3) 45%, transparent)",
  bad: "var(--red)",
} as const;

const VARS = { "--chart-line": "color-mix(in oklab, var(--leaf) 55%, var(--sage))" } as CSSProperties;
const PLOT_H = "h-44 sm:h-52";

export type Grain = "day" | "week" | "month";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "3 Nov" for a day or week, "Nov 26" for a month (YYYY-MM). */
export function shortDate(d: string): string {
  const [y, m, day] = d.split("-");
  const month = MONTHS[Number(m) - 1];
  if (!month) return d;
  return day ? `${Number(day)} ${month}` : `${month} ${y!.slice(2)}`;
}

/** The tooltip title: "3 Nov 2026", "Week of 3 Nov 2026" or "November 2026". */
export function periodTitle(d: string, grain: Grain = "day"): string {
  const [y, m, day] = d.split("-");
  const month = MONTHS[Number(m) - 1];
  if (!month) return d;
  if (!day || grain === "month") return `${new Date(Date.UTC(Number(y), Number(m) - 1, 1)).toLocaleString("en-GB", { month: "long", timeZone: "UTC" })} ${y}`;
  return `${grain === "week" ? "Week of " : ""}${Number(day)} ${month} ${y}`;
}

type XLabel = { at: number; text: string; minor?: boolean };

/** Even x labels for points at `at(i)`; the middle ones hide on phones. */
function xLabels(n: number, at: (i: number) => number, text: (i: number) => string, max = 5): XLabel[] {
  const idx = xLabelIndices(n, max);
  return idx.map((i, j) => ({ at: at(i), text: text(i), minor: j > 0 && j < idx.length - 1 && j % 2 === 1 }));
}

/** Axis labels, gridlines and the hover layer around a plot. */
function ChartFrame({ scale, format, xs, tips, label, children }: { scale: Scale; format: (v: number) => string; xs: XLabel[]; tips: ChartTip[]; label: string; children: ReactNode }) {
  const ticks = tickLabels(scale.ticks, format);
  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1.5 text-caption text-fg-2" style={VARS}>
      <div aria-hidden="true" className={`relative ${PLOT_H} text-right`}>
        {/* Sizes the column to the widest label. */}
        <div className="invisible h-0 overflow-hidden">
          {ticks.map((t) => (
            <div key={t.value} className="tnum whitespace-nowrap">{t.text}</div>
          ))}
        </div>
        {ticks.map((t) => (
          <span key={t.value} className="tnum absolute right-0 translate-y-1/2 whitespace-nowrap leading-none" style={{ bottom: `${toPercent(t.value, scale)}%` }}>
            {t.text}
          </span>
        ))}
      </div>
      <ChartHover tips={tips} label={label} className={PLOT_H}>
        {ticks.map((t) => (
          <span key={t.value} aria-hidden="true" className={`absolute inset-x-0 border-t ${t.value === 0 ? "border-line-3" : "border-line"}`} style={{ bottom: `${toPercent(t.value, scale)}%` }} />
        ))}
        {children}
      </ChartHover>
      <span />
      <div aria-hidden="true" className="relative h-4">
        {xs.map((l, i) => (
          <span
            key={`${l.at}-${l.text}`}
            className={`tnum absolute top-0 whitespace-nowrap leading-4 ${l.minor ? "max-sm:hidden" : ""}`}
            style={{ left: `${l.at}%`, translate: i === 0 && l.at < 10 ? "0 0" : i === xs.length - 1 && l.at > 90 ? "-100% 0" : "-50% 0" }}
          >
            {l.text}
          </span>
        ))}
      </div>
    </div>
  );
}

/** What a chart shows when there's nothing to draw, in the space the chart would take. */
export function ChartEmpty({ children }: { children: ReactNode }) {
  return <div className={`grid ${PLOT_H} place-items-center rounded-control bg-surface-2 px-4 text-center text-ui text-fg-2`}>{children}</div>;
}

/** Splits a series at its gaps into polyline point lists. */
function segments(values: (number | null)[], x: (i: number) => number, y: (v: number) => number): string[] {
  const out: string[] = [];
  let cur: string[] = [];
  values.forEach((v, i) => {
    if (v === null || !Number.isFinite(v)) {
      if (cur.length) out.push(cur.join(" "));
      cur = [];
    } else cur.push(`${x(i).toFixed(2)},${y(v).toFixed(2)}`);
  });
  if (cur.length) out.push(cur.join(" "));
  return out;
}

/** The area under one segment, down to the baseline. */
function areaOf(pts: string, base: number): string {
  const list = pts.split(" ");
  const first = list[0]!.split(",")[0];
  const last = list[list.length - 1]!.split(",")[0];
  return `${first},${base} ${pts} ${last},${base}`;
}

const stroke = { fill: "none", vectorEffect: "non-scaling-stroke", strokeLinejoin: "round", strokeLinecap: "round" } as const;

/** A line over periods, with an optional dashed comparison (the period before). */
export function LineChart({
  periods,
  values,
  previous,
  format,
  label,
  grain = "day",
  integer = false,
  names = { current: "This period", previous: "Period before" },
  empty = "No numbers in this period yet.",
}: {
  periods: string[];
  values: (number | null)[];
  previous?: (number | null)[];
  format: (v: number) => string;
  label: string;
  grain?: Grain;
  /** Whole-number ticks (counts, money without pence). */
  integer?: boolean;
  names?: { current: string; previous: string };
  empty?: ReactNode;
}) {
  const n = values.length;
  if (!n || nothingToDraw(values, previous ?? [])) return <ChartEmpty>{empty}</ChartEmpty>;
  const all = [...values, ...(previous ?? [])].filter((v): v is number => v !== null && Number.isFinite(v));
  const scale = niceScale(Math.min(0, ...all), Math.max(0, ...all), { integer });
  const x = (i: number) => (n <= 1 ? 50 : (i / (n - 1)) * 100);
  const y = (v: number) => 100 - toPercent(v, scale);
  const base = y(Math.max(scale.min, 0));
  const lines = segments(values, x, y);
  const point = (v: number | null | undefined) => (v === null || v === undefined ? null : toPercent(v, scale));
  const tips: ChartTip[] = periods.map((p, i) => ({
    x: x(i),
    title: periodTitle(p, grain),
    rows: [
      { name: names.current, value: values[i] == null ? "No data" : format(values[i]!), colour: CHART.line, y: point(values[i]) },
      ...(previous ? [{ name: names.previous, value: previous[i] == null ? "No data" : format(previous[i]!), colour: CHART.comparison, y: point(previous[i]) }] : []),
    ],
  }));
  return (
    <ChartFrame scale={scale} format={format} xs={xLabels(n, x, (i) => shortDate(periods[i]!))} tips={tips} label={label}>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" className="absolute inset-0 size-full overflow-visible">
        {lines.map((pts) => (
          <polygon key={`a${pts}`} points={areaOf(pts, base)} fill={CHART.area} opacity="0.85" />
        ))}
        {previous ? segments(previous, x, y).map((pts) => <polyline key={`p${pts}`} points={pts} {...stroke} stroke={CHART.comparison} strokeWidth="1.5" strokeDasharray="4 3" />) : null}
        {lines.map((pts) => (
          <polyline key={`l${pts}`} points={pts} {...stroke} stroke={CHART.line} strokeWidth="2" />
        ))}
      </svg>
      {n === 1 && values[0] != null ? (
        <span aria-hidden="true" className="absolute size-2 -translate-x-1/2 translate-y-1/2 rounded-full" style={{ left: "50%", bottom: `${toPercent(values[0], scale)}%`, background: CHART.line }} />
      ) : null}
    </ChartFrame>
  );
}

type Band = { date: string; mean: number; low80: number; high80: number; low95: number; high95: number };

/** History as a solid line, then the forecast mean dashed inside its 80% and 95% ranges. */
export function ForecastChart({ history, forecast, format, label, integer = false }: { history: { date: string; value: number }[]; forecast: Band[]; format: (v: number) => string; label: string; integer?: boolean }) {
  const periods = [...history.map((h) => h.date), ...forecast.map((f) => f.date)];
  const n = periods.length;
  if (!n || nothingToDraw(history.map((h) => h.value), forecast.map((f) => f.high95))) return <ChartEmpty>No numbers to forecast yet.</ChartEmpty>;
  const hi = Math.max(0, ...history.map((h) => h.value), ...forecast.map((f) => f.high95));
  const lo = Math.min(0, ...history.map((h) => h.value), ...forecast.map((f) => f.low95));
  const scale = niceScale(lo, hi, { integer });
  const x = (i: number) => (n <= 1 ? 50 : (i / (n - 1)) * 100);
  const y = (v: number) => 100 - toPercent(v, scale);
  const off = history.length;
  const pts = (vals: number[], start: number) => vals.map((v, i) => `${x(start + i).toFixed(2)},${y(v).toFixed(2)}`);
  const band = (low: number[], high: number[]) => [...pts(high, off), ...pts(low, off).reverse()].join(" ");
  const lastHist = history[history.length - 1];
  const mean = [...(lastHist ? [`${x(off - 1).toFixed(2)},${y(lastHist.value).toFixed(2)}`] : []), ...pts(forecast.map((f) => f.mean), off)].join(" ");

  let xs = xLabels(n, x, (i) => shortDate(periods[i]!));
  if (off > 0 && off < n) {
    const today = x(off);
    xs = xs.filter((l) => Math.abs(l.at - today) > 12);
    xs.push({ at: today, text: "Today" });
    xs.sort((a, b) => a.at - b.at);
  }
  const tips: ChartTip[] = [
    ...history.map((h, i) => ({ x: x(i), title: periodTitle(h.date), rows: [{ name: "Actual", value: format(h.value), colour: CHART.actual, y: toPercent(h.value, scale) }] })),
    ...forecast.map((f, i) => ({
      x: x(off + i),
      title: periodTitle(f.date),
      rows: [
        { name: "Forecast", value: format(f.mean), colour: CHART.line, y: toPercent(f.mean, scale) },
        { name: "80% range", value: `${format(f.low80)} to ${format(f.high80)}`, colour: CHART.band80 },
      ],
    })),
  ];
  return (
    <ChartFrame scale={scale} format={format} xs={xs} tips={tips} label={label}>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" className="absolute inset-0 size-full overflow-visible">
        {forecast.length ? <polygon points={band(forecast.map((f) => f.low95), forecast.map((f) => f.high95))} fill={CHART.band95} /> : null}
        {forecast.length ? <polygon points={band(forecast.map((f) => f.low80), forecast.map((f) => f.high80))} fill={CHART.band80} /> : null}
        {off > 0 && off < n ? <line x1={x(off)} x2={x(off)} y1={0} y2={100} stroke="var(--line-3)" strokeDasharray="2 3" vectorEffect="non-scaling-stroke" /> : null}
        {history.length ? <polyline points={pts(history.map((h) => h.value), 0).join(" ")} {...stroke} stroke={CHART.actual} strokeWidth="1.5" /> : null}
        {forecast.length ? <polyline points={mean} {...stroke} stroke={CHART.line} strokeWidth="2" strokeDasharray="5 3" /> : null}
      </svg>
    </ChartFrame>
  );
}

/** Stacked bars per period (e.g. positive, neutral and negative feedback a month). */
export function StackedBarChart({
  periods,
  series,
  format = (v) => Math.round(v).toLocaleString("en-GB"),
  label,
  grain = "month",
  totalName = "Total",
  empty = "Nothing to show yet.",
}: {
  periods: string[];
  /** Bottom to top. */
  series: { name: string; colour: string; values: number[] }[];
  format?: (v: number) => string;
  label: string;
  grain?: Grain;
  totalName?: string;
  empty?: ReactNode;
}) {
  const n = periods.length;
  const totals = periods.map((_, i) => series.reduce((t, s) => t + Math.max(0, s.values[i] ?? 0), 0));
  if (!n || nothingToDraw(totals)) return <ChartEmpty>{empty}</ChartEmpty>;
  const scale = niceScale(0, Math.max(...totals), { integer: true });
  const at = (i: number) => ((i + 0.5) / n) * 100;
  const tips: ChartTip[] = periods.map((p, i) => ({
    x: at(i),
    title: periodTitle(p, grain),
    rows: [...[...series].reverse().map((s) => ({ name: s.name, value: format(s.values[i] ?? 0), colour: s.colour })), { name: totalName, value: format(totals[i]!), colour: "transparent" }],
  }));
  return (
    <ChartFrame scale={scale} format={format} xs={xLabels(n, at, (i) => shortDate(periods[i]!), n <= 12 ? 12 : 6)} tips={tips} label={label}>
      <div aria-hidden="true" className="absolute inset-0 flex items-end">
        {periods.map((p, i) => (
          <div key={p} className="flex h-full items-end justify-center" style={{ width: `${100 / n}%` }}>
            <div className="flex w-3/5 max-w-7 flex-col-reverse overflow-hidden rounded-t-tiny" style={{ height: `${toPercent(totals[i]!, scale)}%` }}>
              {series.map((s) =>
                (s.values[i] ?? 0) > 0 ? <span key={s.name} className="block w-full shrink-0" style={{ height: `${((s.values[i] ?? 0) / (totals[i] || 1)) * 100}%`, background: s.colour }} /> : null,
              )}
            </div>
          </div>
        ))}
      </div>
    </ChartFrame>
  );
}

/** A small trend line with no axes, for stat tiles and theme cards. */
export function Sparkline({ values, label, className = "h-8 w-full" }: { values: number[]; label?: string; className?: string }) {
  if (values.length < 2) return null;
  const max = Math.max(...values);
  const min = Math.min(0, ...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * 100).toFixed(2)},${(30 - ((v - min) / span) * 27).toFixed(2)}`).join(" ");
  return (
    <svg viewBox="0 0 100 30" preserveAspectRatio="none" className={`block ${className}`} style={VARS} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <polygon points={`0,30 ${pts} 100,30`} fill={CHART.area} />
      <polyline points={pts} {...stroke} stroke={CHART.line} strokeWidth="1.5" />
    </svg>
  );
}

/** The key under or beside a chart. */
export function ChartLegend({ items }: { items: { label: ReactNode; colour: string; kind?: "line" | "dashed" | "box" }[] }) {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-meta text-fg-2" style={VARS}>
      {items.map((it, i) => (
        <li key={i} className="flex items-center gap-1.5">
          {it.kind === "box" ? (
            <span aria-hidden="true" className="size-2.5 shrink-0 rounded-tiny" style={{ background: it.colour }} />
          ) : (
            <span aria-hidden="true" className="w-4 shrink-0 border-t-2" style={{ borderColor: it.colour, borderStyle: it.kind === "dashed" ? "dashed" : "solid" }} />
          )}
          {it.label}
        </li>
      ))}
    </ul>
  );
}
