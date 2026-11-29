// A confidence interval drawn against "no change": the bar is the likely range of
// the true effect, the dot the best estimate, the dashed line zero.

const W = 220;
const H = 30;
const MID = W / 2;
const PAD = 10;

export function EffectBar({ ci, point, domain, tone }: { ci: [number, number]; point: number; domain: number; tone: "good" | "bad" | "neutral" }) {
  const scale = (MID - PAD) / (domain || 1);
  const x = (v: number) => Math.min(W - 2, Math.max(2, MID + v * scale));
  const lo = x(ci[0]);
  const hi = x(ci[1]);
  const colour = tone === "good" ? "text-leaf" : tone === "bad" ? "text-red" : "text-fg-3";
  const label = `Effect ${(point * 100).toFixed(1)}%, likely between ${(ci[0] * 100).toFixed(1)}% and ${(ci[1] * 100).toFixed(1)}%`;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label={label} className={`block max-w-full ${colour}`}>
      <title>{label}</title>
      <line x1={MID} x2={MID} y1={3} y2={H - 3} stroke="var(--line-3)" strokeDasharray="2 2" />
      <rect x={lo} y={H / 2 - 4} width={Math.max(2, hi - lo)} height={8} rx={4} fill="currentColor" opacity={0.35} />
      {ci[0] * scale < -(MID - PAD) ? <path d={`M2 ${H / 2} l5 -4 v8 z`} fill="currentColor" /> : null}
      {ci[1] * scale > MID - PAD ? <path d={`M${W - 2} ${H / 2} l-5 -4 v8 z`} fill="currentColor" /> : null}
      <circle cx={x(point)} cy={H / 2} r={4} fill="currentColor" stroke="var(--surface)" strokeWidth={1.5} />
    </svg>
  );
}
