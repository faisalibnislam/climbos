// Small inline SVG charts (no chart library). Server-renderable; colours come
// from the theme tokens so they follow light and dark mode.

const W = 640;
const H = 200;
const PAD = { l: 52, r: 12, t: 12, b: 24 };
const IW = W - PAD.l - PAD.r;
const IH = H - PAD.t - PAD.b;

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

const shortDate = (d: string) => {
  const [y, m, day] = d.split("-");
  if (!m) return d;
  const month = new Date(Date.UTC(Number(y), Number(m) - 1, 1)).toLocaleString("en-GB", { month: "short", timeZone: "UTC" });
  return day ? `${Number(day)} ${month}` : `${month} ${y!.slice(2)}`;
};

function Axes({ max, min = 0, format, labels }: { max: number; min?: number; format: (v: number) => string; labels: { i: number; n: number; text: string }[] }) {
  const ticks = [0, 0.5, 1];
  return (
    <g className="text-[10px]" fill="var(--fg-3)">
      {ticks.map((t) => {
        const y = PAD.t + IH - t * IH;
        return (
          <g key={t}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y} y2={y} stroke="var(--line-2)" strokeDasharray={t === 0 ? undefined : "2 3"} />
            <text x={PAD.l - 6} y={y + 3} textAnchor="end">{format(min + (max - min) * t)}</text>
          </g>
        );
      })}
      {labels.map((l) => (
        <text key={`${l.i}-${l.text}`} x={PAD.l + (l.n <= 1 ? 0 : (l.i / (l.n - 1)) * IW)} y={H - 6} textAnchor={l.i === 0 ? "start" : l.i === l.n - 1 ? "end" : "middle"}>
          {l.text}
        </text>
      ))}
    </g>
  );
}

const edgeLabels = (periods: string[]) => {
  const n = periods.length;
  if (!n) return [];
  const idx = n > 2 ? [0, Math.floor((n - 1) / 2), n - 1] : n === 2 ? [0, 1] : [0];
  return idx.map((i) => ({ i, n, text: shortDate(periods[i]!) }));
};

/** A line over periods, with an optional dashed comparison line (the previous period). */
export function LineChart({
  periods,
  values,
  previous,
  format,
  label,
}: {
  periods: string[];
  values: (number | null)[];
  previous?: (number | null)[];
  format: (v: number) => string;
  label: string;
}) {
  const n = values.length;
  const max = niceMax(Math.max(0, ...values.map((v) => v ?? 0), ...(previous ?? []).map((v) => v ?? 0)));
  const x = (i: number) => PAD.l + (n <= 1 ? IW / 2 : (i / (n - 1)) * IW);
  const y = (v: number) => PAD.t + IH - (v / max) * IH;
  const path = (vs: (number | null)[]) =>
    vs.map((v, i) => (v === null ? null : `${x(i).toFixed(1)},${y(v).toFixed(1)}`)).filter(Boolean).join(" ");
  const line = path(values);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={label}>
      <Axes max={max} format={format} labels={edgeLabels(periods)} />
      {previous ? <polyline points={path(previous)} fill="none" stroke="var(--fg-3)" strokeWidth="1.25" strokeDasharray="4 3" /> : null}
      {line ? <polygon points={`${x(0)},${y(0)} ${line} ${x(n - 1)},${y(0)}`} fill="var(--lime-soft)" opacity="0.8" /> : null}
      <polyline points={line} fill="none" stroke="var(--leaf)" strokeWidth="2" strokeLinejoin="round" />
    </svg>
  );
}

type Band = { date: string; mean: number; low80: number; high80: number; low95: number; high95: number };

/** History as a solid line, then the forecast mean dashed inside its 80% and 95% bands. */
export function ForecastChart({ history, forecast, format, label }: { history: { date: string; value: number }[]; forecast: Band[]; format: (v: number) => string; label: string }) {
  const periods = [...history.map((h) => h.date), ...forecast.map((f) => f.date)];
  const n = periods.length;
  const hi = Math.max(0, ...history.map((h) => h.value), ...forecast.map((f) => f.high95));
  const lo = Math.min(0, ...history.map((h) => h.value), ...forecast.map((f) => f.low95));
  const max = niceMax(hi);
  const min = lo < 0 ? -niceMax(-lo) : 0;
  const x = (i: number) => PAD.l + (n <= 1 ? IW / 2 : (i / (n - 1)) * IW);
  const y = (v: number) => PAD.t + IH - ((v - min) / (max - min)) * IH;
  const off = history.length;
  const pts = (vals: number[], start: number) => vals.map((v, i) => `${x(start + i).toFixed(1)},${y(v).toFixed(1)}`);
  const band = (low: number[], high: number[]) => [...pts(high, off), ...pts(low, off).reverse()].join(" ");
  const lastHist = history[history.length - 1];
  const mean = [...(lastHist ? [`${x(off - 1).toFixed(1)},${y(lastHist.value).toFixed(1)}`] : []), ...pts(forecast.map((f) => f.mean), off)].join(" ");
  const labels = edgeLabels(periods);
  if (off > 0 && off < n) labels.splice(1, labels.length > 2 ? 1 : 0, { i: off, n, text: "Today" });
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={label}>
      <Axes max={max} min={min} format={format} labels={labels} />
      <polygon points={band(forecast.map((f) => f.low95), forecast.map((f) => f.high95))} fill="var(--lime-soft)" opacity="0.55" />
      <polygon points={band(forecast.map((f) => f.low80), forecast.map((f) => f.high80))} fill="var(--lime)" opacity="0.35" />
      {off > 0 && off < n ? <line x1={x(off)} x2={x(off)} y1={PAD.t} y2={PAD.t + IH} stroke="var(--line-3)" strokeDasharray="2 3" /> : null}
      <polyline points={pts(history.map((h) => h.value), 0).join(" ")} fill="none" stroke="var(--fg-2)" strokeWidth="1.5" strokeLinejoin="round" />
      <polyline points={mean} fill="none" stroke="var(--leaf)" strokeWidth="2" strokeDasharray="5 3" strokeLinejoin="round" />
    </svg>
  );
}
