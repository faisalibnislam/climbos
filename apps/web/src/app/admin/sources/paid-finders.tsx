// Admin › Data sources: the team's one monthly limit for paid contact finders (docs/gaps-2026-12.md G1). Paid
// finders run only when someone clicks with "Include paid lookups"; every call holds its cost from this limit in the
// team's budget ledger, a warning comes at 80% and nothing paid runs at 100%. Each paid call is listed with its cost;
// a lookup already answered is reused (listed at $0), never paid for twice. Data: rpc climbos_paid_finders.

import { Disclosure } from "@/components/ui";
import { CopyValue } from "@/components/ui/copy-value";
import { NumberSetting } from "../settings/setting-fields";
import { num, when } from "../format";

export type PaidFindersCall = {
  id: string;
  created_at: string;
  provider: string;
  kind: string;
  lookup_key: string;
  outcome: "found" | "not_found" | "failed" | "reused";
  credits: number;
  cost_usd: number;
  result: { address?: string; status?: string; phone?: string } | null;
  workspace: string | null;
  requested_by: string | null;
};

export type PaidFindersData = {
  cap_usd: number;
  spent_usd: number;
  held_usd: number;
  remaining_usd: number;
  month: string;
  from: "team" | "log";
  level: "ok" | "warn" | "stop";
  line: string;
  finders: { id: string; label: string; usd_per_credit: number }[];
  by_finder: { provider: string; calls: number; reused: number; credits: number; usd: number }[];
  recent: PaidFindersCall[];
};

export const PAID_FINDERS_CAP_KEY = "paid_finders_monthly_cap_usd";

const usd = (n: number) => {
  const s = `$${Number(n).toFixed(2)}`;
  return s.endsWith(".00") ? s.slice(0, -3) : s;
};
const cents = (n: number) => `$${Number(n).toFixed(Number(n) < 0.1 && Number(n) > 0 ? 3 : 2)}`;

const OUTCOME: Record<PaidFindersCall["outcome"], string> = { found: "Found", not_found: "Not found", failed: "Failed, not charged", reused: "Reused, not paid again" };
const KIND: Record<string, string> = { find_email: "Email", verify_email: "Email check", phone: "Email and mobile", firmographics: "Company facts" };

/** What was looked up, in words: "jane doe at acme.co.uk", "jane@acme.co.uk". */
export function lookupWords(key: string): string {
  const i = key.indexOf(":");
  const rest = i >= 0 ? key.slice(i + 1) : key;
  const parts = rest.split("|");
  if (parts.length === 3) return `${[parts[0], parts[1]].filter(Boolean).join(" ")} at ${parts[2]}`;
  return rest;
}

export function PaidFinders({ data, canChange }: { data: PaidFindersData | null; canChange: boolean }) {
  const label = (id: string) => data?.finders.find((f) => f.id === id)?.label ?? id;
  const used = data ? Math.min(100, data.cap_usd > 0 ? ((data.spent_usd + data.held_usd) / data.cap_usd) * 100 : 100) : 0;
  const fill = data?.level === "stop" ? "bg-red" : data?.level === "warn" ? "bg-amber" : "bg-leaf";
  return (
    <li className="flex flex-col gap-3 px-4 py-4" data-filter-text="paid finders contact email phone monthly limit cap dollars hunter tomba snov people data labs bettercontact budget">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="text-ui font-medium">Paid contact finders, all providers, dollars a month</span>
          <span className={`text-meta tnum ${data?.level === "stop" ? "text-red" : data?.level === "warn" ? "text-amber" : "text-fg-2"}`}>
            {data ? data.line : "Couldn't read this month's spending."}
          </span>
        </span>
        <NumberSetting settingKey={PAID_FINDERS_CAP_KEY} value={data?.cap_usd ?? 25} label="Paid contact finders monthly limit in dollars" max={100_000} disabled={!canChange} />
      </div>
      {data ? (
        <>
          <div role="meter" aria-label="Paid finder limit used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(used)} className="h-1.5 w-full overflow-hidden rounded-full bg-line">
            <div className={`h-full rounded-full ${fill}`} style={{ width: `${used}%` }} />
          </div>
          <p className="text-meta text-fg-2">
            Only runs someone starts with Include paid lookups use them. Costs are estimates at each provider&apos;s list price ({data.finders.map((f) => `${f.label} ${cents(f.usd_per_credit)}`).join(", ")} a credit).
            {data.from === "log" ? " The team's ledger couldn't be reached, so this shows this Mac's log." : ""}
          </p>
          {data.by_finder.length ? (
            <ul className="flex flex-wrap gap-x-4 gap-y-1 text-meta text-fg-2 tnum">
              {data.by_finder.map((b) => (
                <li key={b.provider}>
                  {label(b.provider)}: {num(b.calls)} paid, {num(b.reused)} reused, {usd(b.usd)}
                </li>
              ))}
            </ul>
          ) : null}
          <Disclosure summary={`Paid calls (${num(data.recent.length)} latest)`} summaryClassName="text-meta font-medium text-fg-2">
            {data.recent.length ? (
              <ul className="mt-2 flex flex-col divide-y divide-line">
                {data.recent.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-meta">
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-fg">
                        {label(c.provider)} · {KIND[c.kind] ?? c.kind} · {lookupWords(c.lookup_key)}
                      </span>
                      <span className="text-fg-2">
                        {OUTCOME[c.outcome]} · {when(c.created_at)}
                        {c.requested_by ? ` · ${c.requested_by}` : ""}
                        {c.workspace ? ` · ${c.workspace}` : ""}
                      </span>
                      {c.result?.address ? <CopyValue value={c.result.address} label="email" /> : null}
                      {c.result?.phone ? <CopyValue value={c.result.phone} label="phone" /> : null}
                    </span>
                    <span className="tnum text-fg">{cents(c.cost_usd)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-meta text-fg-2">No paid calls yet.</p>
            )}
          </Disclosure>
        </>
      ) : null}
    </li>
  );
}
