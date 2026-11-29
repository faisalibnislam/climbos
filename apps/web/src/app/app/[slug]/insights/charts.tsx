// Inline SVG charts for the Insights page, in the style of components/charts.tsx.

import type { SentimentPoint } from "@climbos/insights";
import { monthLabel, sentimentScore } from "@/lib/insights";

const W = 640;
const H = 180;
const PAD = { l: 32, r: 8, t: 10, b: 24 };
const IW = W - PAD.l - PAD.r;
const IH = H - PAD.t - PAD.b;

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

/** Feedback per month, split into positive, neutral and negative. */
export function SentimentBars({ points }: { points: SentimentPoint[] }) {
  const n = points.length;
  const max = niceMax(Math.max(1, ...points.map((p) => p.count)));
  const slot = IW / Math.max(1, n);
  const bw = Math.min(28, slot * 0.6);
  const y = (v: number) => PAD.t + IH - (v / max) * IH;
  const label = points.map((p) => `${monthLabel(p.period)}: ${p.count} (${p.positive} positive, ${p.negative} negative)`).join("; ");
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`Feedback by month. ${label}`}>
      <g className="text-[10px]" fill="var(--fg-3)">
        {[0, 0.5, 1].map((t) => (
          <g key={t}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(max * t)} y2={y(max * t)} stroke="var(--line-2)" strokeDasharray={t ? "2 3" : undefined} />
            <text x={PAD.l - 6} y={y(max * t) + 3} textAnchor="end">{Math.round(max * t)}</text>
          </g>
        ))}
      </g>
      {points.map((p, i) => {
        const x = PAD.l + slot * i + (slot - bw) / 2;
        const neg = (p.negative / max) * IH;
        const neu = (p.neutral / max) * IH;
        const pos = (p.positive / max) * IH;
        const base = PAD.t + IH;
        return (
          <g key={p.period}>
            <title>{`${monthLabel(p.period)}: ${p.count} pieces, average ${sentimentScore(p.average)}`}</title>
            {neg ? <rect x={x} y={base - neg} width={bw} height={neg} fill="var(--red)" opacity="0.75" rx="2" /> : null}
            {neu ? <rect x={x} y={base - neg - neu} width={bw} height={neu} fill="var(--fg-3)" opacity="0.35" rx="2" /> : null}
            {pos ? <rect x={x} y={base - neg - neu - pos} width={bw} height={pos} fill="var(--leaf)" rx="2" /> : null}
            {n <= 12 || i % 2 === 0 ? (
              <text x={x + bw / 2} y={H - 8} textAnchor="middle" className="text-[10px]" fill="var(--fg-3)">{monthLabel(p.period, false)}</text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}

/** A tiny line of a theme's monthly mentions. */
export function Sparkline({ values, label }: { values: number[]; label: string }) {
  const w = 96;
  const h = 24;
  const max = Math.max(1, ...values);
  const n = values.length;
  const pts = values.map((v, i) => `${(n <= 1 ? w / 2 : (i / (n - 1)) * (w - 2) + 1).toFixed(1)},${(h - 2 - (v / max) * (h - 4)).toFixed(1)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width={w} height={h} role="img" aria-label={label} className="shrink-0">
      <polyline points={pts} fill="none" stroke="var(--leaf)" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}
