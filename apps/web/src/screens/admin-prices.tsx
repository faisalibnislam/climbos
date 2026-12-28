"use client";
// Admin > Prices, for the platform owner: how a package is made up, what another profit would change, and the bills that come every month.
import { useEffect, useState } from "react";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { day, DOLLAR, money, plural } from "@/lib/format";
import { siteCost } from "@/lib/more-cost";
import { Button, Card, Confirm, cx, Field, IconButton, Notice, NumberField, PANEL, Row, Waiting } from "@/ui/kit";
import { cents } from "./admin-figures";

const usd = (n: number) => money(Math.round(n * 100) * (DOLLAR / 100)), SIZES = [10, 25, 50];

export function Prices() {
  // What a package is made of is worked out by the backend, so it is asked again a moment after the profit was typed. Until the answer comes, the last one stays.
  const [typed, setTyped] = useState<number | null>(null), [tries, setTries] = useState<number | null>(null), { data: fresh, error: lost } = useData("models.pricing", tries === null ? {} : { profit: tries }), [data, setData] = useState<Answer<"models.pricing"> | undefined>(fresh);
  useEffect(() => { const t = setTimeout(() => setTries(typed), 200); return () => clearTimeout(t); }, [typed]);
  useEffect(() => { if (fresh) setData(fresh); }, [fresh]);
  const { data: use } = useData("models.get", {}), { data: figures } = useData("models.figures", use ? { use } : null), { busy, error, act } = useAct(), [asks, setAsks] = useState(false);
  if (!data) return lost ? <Notice text={lost.message} /> : <Waiting text="Reading the prices" />;
  const profit = typed ?? data.profit ?? data.tries, waits = data.tries !== profit, same = data.profit !== null && profit === data.profit, head = "px-4 py-2.5 text-right font-medium", first = "px-4 py-2.5 text-left font-medium", cell = "px-4 py-2.5 text-right tabular-nums";
  const small = data.packs[0]!;
  return (
    <>
      {error && <Notice text={error} />}
      {data.profit === null && <Notice tone="amber" text="The packages still bring what they did before. Save a profit and customers get the new ones." />}
      <Card title="How a price is made" note={data.since ? `In use since ${day(data.since)}` : undefined}>
        <Row title="AI" note="Claude and Google, counted for every request"><span className="text-fg-2">What it really costs</span></Row>
        <Row title="Servers" note={`${usd(data.servers)} for a thousand requests to the AI: the time the test server is busy with them, estimated`}><span className="text-fg-2">What it really costs</span></Row>
        <Row title="Your profit" note="On top of both"><NumberField label="Profit in percent" min={data.least} max={data.most} value={profit} live onChange={setTyped} /><span>%</span></Row>
        <Row title="Payment fee" note={`Polar’s, added so it doesn’t eat the profit. A card from outside the United States costs ${data.abroad}% more, which comes out of the profit`}><span className="text-fg-2">5% and 50¢</span></Row>
      </Card>
      <Card title="Packages" note="Your profit once every credit of a package is used. What nobody uses is left on top.">
        <div tabIndex={0} role="group" aria-label="Packages" className="overflow-x-auto"><table className="w-full min-w-[720px] text-ui">
          <thead><tr className="border-b border-line-2 text-meta text-fg-2"><th className={first}>Package</th><th className={head}>Payment fee</th><th className={head}>AI and servers</th><th className={head}>Your profit</th><th className={head}>With a foreign card</th><th className={head}>Credits today</th><th className={head}>Credits then</th></tr></thead>
          <tbody>{data.packs.map((x) => { const p = x.price, now = x.today; return <tr key={p} className="border-b border-line last:border-b-0"><td className="px-4 py-2.5 font-semibold">${p}</td><td className={cell}>{usd(x.fee)}</td><td className={cell}>{usd(x.cost)}</td><td className={cx(cell, x.left < 0 && "text-red")}>{usd(x.left)}</td><td className={cx(cell, x.abroad < 0 && "text-red")}>{usd(x.abroad)}</td><td className={cx(cell, "text-fg-2")}>{now.toLocaleString("en-US")}</td><td className={cx(cell, "font-semibold")}>{x.credits.toLocaleString("en-US")}</td></tr>; })}</tbody>
        </table></div>
      </Card>
      {figures && <Card title="What a website test would cost a customer" note={`With the $${small.price} package and today’s models. A larger package makes it a little less.`}>
        <div tabIndex={0} role="group" aria-label="What tests cost" className="overflow-x-auto"><table className="w-full min-w-[560px] text-ui">
          <thead><tr className="border-b border-line-2 text-meta text-fg-2"><th className={first}>Test</th><th className={head}>Costs climbOS</th><th className={head}>Credits</th><th className={head}>Today</th><th className={head}>Then</th></tr></thead>
          <tbody>{SIZES.map((n) => { const c = Math.round(siteCost(figures.costs, n) * 100); return <tr key={n} className="border-b border-line last:border-b-0"><td className="px-4 py-2.5">{plural(n, "visitor")}</td><td className={cell}>{usd(c * data.credit)}</td><td className={cell}>{c.toLocaleString("en-US")}</td><td className={cx(cell, "text-fg-2")}>{usd((c * small.price) / small.today)}</td><td className={cx(cell, "font-semibold")}>{usd((c * small.price) / small.credits)}</td></tr>; })}</tbody>
        </table></div>
      </Card>}
      <div className="flex flex-wrap items-center gap-3"><p className="min-w-0 flex-1 basis-72 text-meta text-fg-2">Credits people have keep their worth. A change counts for packages bought after you save it, and the website shows it within five minutes.</p>{typed !== null && !same && <Button onClick={() => setTyped(null)}>Undo</Button>}<Button kind="primary" disabled={busy || same || waits} onClick={() => setAsks(true)}>Save new prices…</Button></div>
      <Bills bills={data.bills} />
      {data.before.length > 0 && <Card title="Before">{data.before.map((b) => <Row key={b.until} title={b.profit === null ? "The packages of December 24, 2026" : `${b.profit}% profit`}><span className="text-fg-2">Until {day(b.until)}</span></Row>)}</Card>}
      <Confirm open={asks} title={`Sell packages at ${profit}% profit?`} text={data.packs.map((p) => `$${p.price} brings ${p.credits.toLocaleString("en-US")} credits (${p.today.toLocaleString("en-US")} today).`).join(" ")} actions={[{ title: "Save prices", onClick: () => void act(async () => { await call("models.setProfit", { profit }); refresh("models.pricing", "credits.history"); setTyped(null); }) }]} onClose={() => setAsks(false)} />
    </>
  );
}

type Bill = { name: string; cents: number };
/** What comes every month however much climbOS is used, beside what the servers' part of the tests brought in. */
function Bills({ bills }: { bills: Bill[] }) {
  const { data: t } = useData("admin.totals", { days: 30 }), { busy, error, act } = useAct(), [edits, setEdits] = useState<{ name: string; dollars: number }[] | null>(null), rows = edits ?? bills.map((b) => ({ name: b.name, dollars: b.cents / 100 })), sum = rows.reduce((n, b) => n + b.dollars, 0);
  const server = t?.money?.now.server ?? 0, tests = t?.now.tests ?? 0, each = tests ? server / DOLLAR / tests : 0, set = (n: number, part: Partial<{ name: string; dollars: number }>) => setEdits(rows.map((r, x) => (x === n ? { ...r, ...part } : r)));
  return (
    <section className={cx(PANEL, "flex flex-col gap-4")}>
      <div><h2 className="text-title">Bills that come every month</h2><p className="text-fg-2">Hosting costs this much even with no tests, so it isn’t in the price of one. Add what you pay, such as Convex, Vercel and Fly, to see how many tests cover it.</p></div>
      {rows.length > 0 && <ul className="flex flex-col gap-2">{rows.map((b, n) => <li key={n} className="flex items-center gap-2"><div className="min-w-0 flex-1"><Field label="Name of the bill" placeholder="Such as Convex" maxLength={60} value={b.name} onChange={(name) => set(n, { name })} /></div><NumberField label={`Dollars a month for ${b.name || "this bill"}`} prefix="$" min={0} max={100_000} value={b.dollars} onChange={(dollars) => set(n, { dollars })} /><IconButton name="xmark" kind="ghost" title="Remove" onClick={() => setEdits(rows.filter((_, x) => x !== n))} /></li>)}</ul>}
      <div className="flex flex-wrap items-center gap-2"><Button icon="plus" onClick={() => setEdits([...rows, { name: "", dollars: 0 }])}>Add a bill</Button>{edits && <><Button onClick={() => setEdits(null)}>Cancel</Button><Button kind="primary" disabled={busy || rows.some((b) => !b.name.trim())} onClick={() => void act(async () => { await call("models.setBills", { bills: rows.map((b) => ({ name: b.name, cents: Math.round(b.dollars * 100) })) }); refresh("models.pricing"); setEdits(null); })}>Save bills</Button></>}</div>
      {error && <Notice text={error} />}
      {sum > 0 && <p><b className="font-semibold tabular-nums">{cents(Math.round(sum * 100))} a month.</b> {each > 0 ? `The servers’ part of ${plural(tests, "test")} brought in ${money(server)} in the last 30 days, about ${money(each * DOLLAR)} a test. At that rate, about ${Math.ceil(sum / each).toLocaleString("en-US")} tests a month cover the bills. Until then they come out of your profit.` : "No test ran in the last 30 days, so nothing covers them yet."}</p>}
    </section>
  );
}
