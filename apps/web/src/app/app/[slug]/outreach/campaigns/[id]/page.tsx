import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Card, Pill } from "@/components/ui";
import { createClient } from "@/lib/supabase/server";
import { loadCampaign } from "../campaign-data";
import { fmt, pct } from "../status";

export const metadata: Metadata = { title: "Campaign" };

type Analytics = {
  tracking: { opens: boolean; clicks: boolean };
  totals: {
    people: number;
    sent: number;
    contacted: number;
    delivered: number;
    replies: number;
    positive: number;
    meetings: number;
    bounced: number;
    unsubscribed: number;
    opportunities: number;
    opened: number | null;
    clicked: number | null;
  };
  steps: { step: number; variant: string; sent: number; replies: number; positive: number; opened: number | null; clicked: number | null }[];
  mailboxes: { mailbox_id: string; address: string; sent: number; replies: number; bounced: number }[];
  daily: { day: string; sent: number; replies: number }[];
  winner: Record<string, { winner?: string | null } | undefined> | null;
};

export default async function Overview({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const loaded = await loadCampaign(slug, id);
  if (!loaded) notFound();
  if (loaded.campaign.engine === "legacy") return null;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("outreach_campaign_analytics", { b: id });
  if (error) throw new Error("Couldn't load this campaign's results. Try again.");
  const a = data as Analytics | null;
  const t = a?.totals;

  if (!t || !t.sent) {
    return (
      <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-4 p-4 sm:p-6">
        <Card className="p-6">
          <h3 className="text-[15px] font-semibold">No emails sent yet</h3>
          <p className="mt-1 max-w-[60ch] text-[13px] text-fg-2">
            {t?.people
              ? `${fmt(t.people)} ${t.people === 1 ? "person is" : "people are"} in this campaign. Results show here once the first emails go out.`
              : "Write the emails on Sequence, add people on People, then send it for your approval."}
          </p>
        </Card>
      </div>
    );
  }

  const funnel: { label: string; value: number | null; of?: number }[] = [
    { label: "Sent", value: t.sent },
    ...(a!.tracking.opens ? [{ label: "Opened", value: t.opened, of: t.sent }] : []),
    ...(a!.tracking.clicks ? [{ label: "Clicked", value: t.clicked, of: t.sent }] : []),
    { label: "Replied", value: t.replies, of: t.contacted },
    { label: "Interested", value: t.positive, of: t.replies },
    { label: "Meeting", value: t.meetings, of: t.positive },
  ];
  const leading = new Map<number, string>();
  for (const s of a!.steps) {
    const best = a!.steps.filter((x) => x.step === s.step).reduce((x, y) => (y.sent && y.replies / y.sent > (x.sent ? x.replies / x.sent : 0) ? y : x));
    if (best.replies) leading.set(s.step, best.variant);
  }
  const multi = new Set(a!.steps.map((s) => s.step).filter((n, _, all) => all.filter((x) => x === n).length > 1));

  return (
    <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 p-4 sm:p-6">
      <section aria-label="Results" className={`grid gap-3 ${funnel.length === 4 ? "grid-cols-2 md:grid-cols-4" : funnel.length === 6 ? "grid-cols-2 md:grid-cols-3 xl:grid-cols-6" : "grid-cols-2 md:grid-cols-5"}`}>
        {funnel.map((f) => (
          <Card key={f.label} className="flex flex-col gap-1 p-4">
            <span className="text-xs text-fg-2">{f.label}</span>
            <span className="tnum text-[28px] font-semibold leading-tight tracking-tight">{fmt(f.value)}</span>
            {f.of !== undefined && f.value !== null ? <span className="tnum text-xs text-fg-2">{pct(f.value, f.of)}</span> : null}
          </Card>
        ))}
      </section>

      <div className="grid gap-3 md:grid-cols-4">
        {[
          ["Delivered", t.delivered],
          ["Bounced", t.bounced],
          ["Unsubscribed", t.unsubscribed],
          ["Opportunities", t.opportunities],
        ].map(([label, n]) => (
          <div key={label as string} className="flex items-baseline justify-between rounded-card border border-line px-4 py-3">
            <span className="text-[13px] text-fg-2">{label}</span>
            <span className="tnum text-[14px] font-semibold">{fmt(n as number)}</span>
          </div>
        ))}
      </div>

      <Card className="flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-[14px] font-semibold">Last 30 days</h3>
          <span className="flex items-center gap-3 text-xs text-fg-2">
            <span className="flex items-center gap-1">
              <span className="size-2 rounded-full bg-fg-3" aria-hidden /> Sent
            </span>
            <span className="flex items-center gap-1">
              <span className="size-2 rounded-full bg-leaf" aria-hidden /> Replies
            </span>
          </span>
        </div>
        <DailyChart days={a!.daily} />
      </Card>

      <Card className="overflow-hidden">
        <h3 className="px-4 pb-2 pt-4 text-[14px] font-semibold">By step and version</h3>
        <ResultsTable
          head={["Step", "Version", "Sent", "Replies", "Interested", ...(a!.tracking.opens ? ["Opened"] : []), ...(a!.tracking.clicks ? ["Clicked"] : [])]}
          rows={a!.steps.map((s) => [
            `Step ${s.step + 1}`,
            <span key="v" className="flex items-center gap-1.5">
              {multi.has(s.step) ? s.variant : "–"}
              {a!.winner?.[String(s.step)]?.winner === s.variant ? <Pill tone="good">Winner</Pill> : multi.has(s.step) && leading.get(s.step) === s.variant ? <Pill tone="good">Leading</Pill> : null}
            </span>,
            fmt(s.sent),
            `${fmt(s.replies)} (${pct(s.replies, s.sent)})`,
            fmt(s.positive),
            ...(a!.tracking.opens ? [fmt(s.opened)] : []),
            ...(a!.tracking.clicks ? [fmt(s.clicked)] : []),
          ])}
        />
      </Card>

      <Card className="overflow-hidden">
        <h3 className="px-4 pb-2 pt-4 text-[14px] font-semibold">By mailbox</h3>
        <ResultsTable head={["Mailbox", "Sent", "Replies", "Bounced"]} rows={a!.mailboxes.map((m) => [m.address, fmt(m.sent), `${fmt(m.replies)} (${pct(m.replies, m.sent)})`, fmt(m.bounced)])} />
      </Card>
    </div>
  );
}

function ResultsTable({ head, rows }: { head: string[]; rows: React.ReactNode[][] }) {
  if (!rows.length) return <p className="px-4 pb-4 text-[13px] text-fg-2">Nothing yet.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[480px] text-[13px]">
        <thead className="bg-surface-2 text-left text-xs text-fg-2">
          <tr>
            {head.map((h, i) => (
              <th key={h} scope="col" className={`px-4 py-2 font-medium ${i > 1 || (i === 1 && head[0] === "Mailbox") ? "text-right" : ""}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="tnum">
          {rows.map((r, n) => (
            <tr key={n} className="h-11 border-t border-line">
              {r.map((cell, i) => (
                <td key={i} className={`px-4 py-2 ${i > 1 || (i === 1 && head[0] === "Mailbox") ? "text-right" : ""} ${i === 0 ? "font-medium" : ""}`}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Sent as bars, replies as a line, one point a day. */
function DailyChart({ days }: { days: { day: string; sent: number; replies: number }[] }) {
  const W = 640;
  const H = 180;
  const pad = { l: 32, r: 8, t: 8, b: 22 };
  const n = Math.max(1, days.length);
  const max = Math.max(1, ...days.map((d) => d.sent), ...days.map((d) => d.replies));
  const bw = (W - pad.l - pad.r) / n;
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / max);
  const line = days.map((d, i) => `${(pad.l + i * bw + bw / 2).toFixed(1)},${y(d.replies).toFixed(1)}`).join(" ");
  const label = (s: string) => new Date(`${s}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label="Emails sent and replies per day for the last 30 days">
      <line x1={pad.l} x2={W - pad.r} y1={y(0)} y2={y(0)} stroke="var(--line-2)" />
      <text x={pad.l - 6} y={y(max) + 4} textAnchor="end" fontSize="10" fill="var(--fg-2)">
        {max}
      </text>
      {days.map((d, i) => (
        <rect key={d.day} x={pad.l + i * bw + bw * 0.15} width={bw * 0.7} y={y(d.sent)} height={Math.max(0, y(0) - y(d.sent))} rx="1.5" fill="var(--fg-3)" opacity="0.45" />
      ))}
      <polyline points={line} fill="none" stroke="var(--leaf)" strokeWidth="2" strokeLinejoin="round" />
      {days.length ? (
        <>
          <text x={pad.l} y={H - 6} fontSize="10" fill="var(--fg-2)">
            {label(days[0]!.day)}
          </text>
          <text x={W - pad.r} y={H - 6} fontSize="10" textAnchor="end" fill="var(--fg-2)">
            {label(days[days.length - 1]!.day)}
          </text>
        </>
      ) : null}
    </svg>
  );
}
