"use client";
// Admin's first page: what needs a person, and how climbOS did over the last days. Money is for the platform owner.
import { useState } from "react";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { creditNumber, DOLLAR, money, when } from "@/lib/format";
import { Button, Card, cx, Icon, Notice, Row, Select, Waiting } from "@/ui/kit";
import type { IconName } from "@/ui/icons";

type Need = Answer<"admin.needs">[number];
const KINDS: Record<Need["kind"], [string, IconName]> = { order: ["Payment without credits", "triangle-exclamation"], payment: ["Card refused", "triangle-exclamation"], refund: ["Refund", "rotate-left"], tests: ["Tests keep breaking", "triangle-exclamation"], fast: ["Spends far more than usual", "bolt"], listening: ["Listening has stopped", "triangle-exclamation"] };
const PERIODS = ["7", "30", "90"] as const;
const cents = (n: number) => money(n * (DOLLAR / 100)), whole = (n: number) => n.toLocaleString("en-US");

export function AdminOverview({ onTeam }: { onTeam: (id: string) => void }) {
  const [days, setDays] = useState<(typeof PERIODS)[number]>("30"), { data: needs, error: lostNeeds } = useData("admin.needs", {}, 30_000), { data: t, error: lost } = useData("admin.totals", { days: Number(days) }, 60_000), { busy, error, act } = useAct();
  const counts = t && ([["New people", t.now.people, t.before.people, whole], ["New teams", t.now.teams, t.before.teams, whole], ["Tests", t.now.tests, t.before.tests, whole], ["Credits sold", t.now.sold, t.before.sold, creditNumber], ["Credits used", t.now.used, t.before.used, creditNumber]] as const);
  const m = t?.money, sums = m && ([["Paid by customers", cents(m.now.paid), cents(m.before.paid)], ["Given back", cents(m.now.refunded), cents(m.before.refunded)], ["Polar’s fees", cents(m.now.fees), cents(m.before.fees)], ["Claude and listening", money(m.now.cost), money(m.before.cost)], ["Servers, estimated", money(m.now.server), money(m.before.server)], ["Left over", money(m.now.profit), money(m.before.profit)]] as const);
  return (
    <>
      {(error ?? lostNeeds?.message ?? lost?.message) && <Notice text={(error ?? lostNeeds?.message ?? lost?.message)!} />}
      <Card title="Needs you" note={needs?.length ? "Press Done once it is dealt with." : undefined}>
        {!needs ? <Row title={<span className="text-fg-2">Looking</span>} /> : !needs.length ? <Row title={<span className="flex items-center gap-2 text-fg-2"><Icon name="circle-check" size={14} />Nothing needs you now</span>} /> : needs.map((n) => (
          <Row key={n.id} title={<span className="flex items-center gap-2"><Icon name={KINDS[n.kind][1]} size={14} className="shrink-0 text-fg-2" />{KINDS[n.kind][0]}{n.team && <span className="text-fg-2">{n.team.name}</span>}</span>} note={`${n.text} ${when(n.at)}`}>
            {n.team && <Button onClick={() => onTeam(n.team!.id)}>Open team</Button>}
            <Button disabled={busy} onClick={() => void act(async () => { await call("admin.dealtWith", { id: n.id }); refresh("admin.needs"); })}>Done</Button>
          </Row>
        ))}
      </Card>
      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3"><h2 className="text-section-title">How it is going</h2><Select label="Days to show" className="w-36" value={days} options={PERIODS} title={(d) => `Last ${d} days`} onChange={setDays} /></div>
        {!t || !counts ? <Waiting text="Adding up the days" /> : <>
          <Figures list={counts.map(([name, now, before, say]) => [name, say(now), say(before)])} />
          {sums && <Figures list={sums} strong="Left over" />}
          <p className="text-meta text-fg-2">Small figures are the {days} days before. {m && "Left over is what customers paid, less refunds, fees, Claude, listening and servers."}</p>
        </>}
      </section>
    </>
  );
}
function Figures({ list, strong }: { list: readonly (readonly [name: string, now: string, before: string])[]; strong?: string }) {
  return <dl className={cx("grid grid-cols-2 gap-3 sm:grid-cols-3", list.length === 5 ? "lg:grid-cols-5" : "lg:grid-cols-6")}>{list.map(([name, now, before]) => <div key={name} className={cx("rounded-card border p-4", name === strong ? "border-fg-3" : "border-line-2")}><dt className="text-meta text-fg-2">{name}</dt><dd className="text-figure tabular-nums">{now}</dd><dd className="text-meta tabular-nums text-fg-2">{before} before</dd></div>)}</dl>;
}
