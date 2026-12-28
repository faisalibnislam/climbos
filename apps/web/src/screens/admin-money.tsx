"use client";
// Admin > Revenue and cost, for the platform owner: what came in, what went out, day by day, by job and by team.
import { useState, type ReactNode } from "react";
import { useData } from "@/lib/call";
import { credits, money, plural } from "@/lib/format";
import { Card, cx, Notice, PANEL, Row, Select, Waiting } from "@/ui/kit";
import { cents, DayBars, Figures, type Period, periodName, PERIODS, WhereItGoes } from "./admin-figures";

export function Money({ onTeam, head }: { onTeam: (id: string) => void; /** The page's title, which the days stand beside. */ head: ReactNode }) {
  const [period, setPeriod] = useState<Period>("30"), n = Number(period), { data: t, error } = useData("admin.totals", { days: n }, 60_000), { data: days } = useData("admin.daily", { days: n }, 60_000), { data: o } = useData("admin.overview", {}, 60_000);
  const m = t?.money, before = (x: string) => `${x} before`;
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">{head}<Select label="Days to show" className="w-40" value={period} options={PERIODS} title={periodName} onChange={setPeriod} /></div>
      {error && <Notice text={error.message} />}
      {!t ? <Waiting text="Adding up the days" /> : m && <>
        <Figures list={[{ name: "Paid by customers", now: cents(m.now.paid), note: before(cents(m.before.paid)) }, { name: "Given back", now: cents(m.now.refunded), note: before(cents(m.before.refunded)) }, { name: "Polar’s fees", now: cents(m.now.fees), note: before(cents(m.before.fees)) }, { name: "AI", now: money(m.now.cost), note: before(money(m.before.cost)) }, { name: "Servers", now: money(m.now.server), note: before(money(m.before.server)) }, { name: "Left over", now: money(m.now.profit), tone: m.now.profit < 0 ? "bad" : "good", note: before(money(m.before.profit)), strong: true }]} />
        <p className="-mt-3 text-meta text-fg-2">Left over is what customers paid, less refunds, fees, AI and servers. Servers are estimated from the requests made; hosting that costs the same every month is on the Prices page. climbOS paid for {money(m.now.free)} of the AI itself, such as your own tests.</p>
      </>}
      {days && days.length > 0 && <div className="grid grid-cols-[minmax(0,1fr)] gap-4 @min-[900px]/page:grid-cols-2">
        <div className={PANEL}><DayBars title="AI cost each day" days={days.map((d) => ({ day: d.day, note: plural(d.tests, "test") }))} value={(x) => days[x]!.money?.cost ?? 0} say={money} /></div>
        <div className={PANEL}>{days.some((d) => d.money?.paid) ? <DayBars title="Paid each day" days={days} value={(x) => days[x]!.money?.paid ?? 0} say={cents} /> : <DayBars title="Tests each day" days={days} value={(x) => days[x]!.tests} say={(v) => plural(v, "test")} />}</div>
      </div>}
      {o?.money && <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 @min-[900px]/page:grid-cols-2">
        <section className={cx(PANEL, "min-w-0")}><h2 className="pb-1 text-title">Where the money goes</h2><p className="pb-3.5 text-meta text-fg-2">Always the last 30 days. {credits(o.money.charge)} were used.</p><WhereItGoes jobs={o.money.jobs} /></section>
        <Card title="Cost by team" note="The ten that cost most this month, at Anthropic and at Google.">{o.money.teams.length ? o.money.teams.map((x) => <Row key={x.id} title={<button type="button" onClick={() => onTeam(x.id)} className="max-w-full truncate text-left underline-offset-2 hover:underline">{x.name}</button>}><span className="tabular-nums">{money(x.cost)}</span></Row>) : <Row title={<span className="text-fg-2">Nothing yet this month</span>} />}</Card>
      </div>}
    </>
  );
}
