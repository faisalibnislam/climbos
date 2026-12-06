// Overview's business numbers, the pure part (business-numbers.tsx reads the tables).

import { money } from "./leads/pipeline/stages";

export type Total = { stage: string; currency: string; deals: number | string; value_cents: number | string };

export type MoneyLine = { text: string; others: number };

/** Money in the currency with the most value, and how many other currencies there are ("£12,400 + 1 more currency"). */
export function moneyLine(byCurrency: Map<string, number>): MoneyLine | null {
  const list = [...byCurrency.entries()].filter(([, c]) => c > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (!list.length) return null;
  const [cur, cents] = list[0];
  return { text: money(cents, cur), others: list.length - 1 };
}

/** Open pipeline value and deals won in the window, from pipeline_totals rows. */
export function pipelineNumbers(rows: Total[]) {
  const open = new Map<string, number>();
  const won = new Map<string, number>();
  let openDeals = 0;
  let wonDeals = 0;
  for (const r of rows) {
    const cents = Number(r.value_cents) || 0;
    const deals = Number(r.deals) || 0;
    if (r.stage === "won") {
      wonDeals += deals;
      won.set(r.currency, (won.get(r.currency) ?? 0) + cents);
    } else if (r.stage !== "lost") {
      openDeals += deals;
      open.set(r.currency, (open.get(r.currency) ?? 0) + cents);
    }
  }
  return { openDeals, open: moneyLine(open), wonDeals, won: moneyLine(won) };
}


/** When a window of `days` days ending now starts, as an ISO time. */
export function windowStart(days: number, now: number = Date.now()): string {
  return new Date(now - days * 86_400_000).toISOString();
}
