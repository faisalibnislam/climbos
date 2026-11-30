import { formatMoney } from "@climbos/ads";

/** Spend against a limit, as a bar: leaf, then amber past 80%, red at the limit. The width eases on the shared curve. */
export function SpendBar({ spent, cap, currency, label }: { spent: number; cap: number; currency: string; label?: string }) {
  const pct = cap > 0 ? Math.min(1, spent / cap) : 0;
  const tone = pct >= 1 ? "bg-red" : pct >= 0.8 ? "bg-amber" : "bg-leaf";
  return (
    <div className="flex min-w-40 flex-col gap-1">
      <div
        className="h-1.5 w-full overflow-hidden rounded-full bg-hover"
        role="meter"
        aria-label={label ?? "Spend against its limit"}
        aria-valuemin={0}
        aria-valuemax={cap}
        aria-valuenow={spent}
      >
        <div className={`h-full rounded-full ${tone} transition-[width] duration-(--dur-progress) ease-out`} style={{ width: `${Math.round(pct * 100)}%` }} />
      </div>
      <p className="tnum text-meta text-fg-2">
        {formatMoney(spent, currency)} of {formatMoney(cap, currency)}
      </p>
    </div>
  );
}
