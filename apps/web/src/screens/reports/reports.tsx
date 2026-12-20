"use client";
// Whether the work paid off, across every part. The charts are fixed; only the dates change.
import { letter } from "@climbos/engine";
import Link from "next/link";
import { call, refresh, useAct, useData } from "@/lib/call";
import { day, plural } from "@/lib/format";
import { Bars, Chart, Funnel, Line, Stat } from "@/ui/chart";
import { Button, ButtonLink, Empty, Notice, PageHeader, Select, Tabs, Tag, Waiting } from "@/ui/kit";
import { Failed } from "@/ui/states";
import { cash } from "@/lib/values";
import { useApp } from "../app";
import { count, DatesButton, dayName, Few, monthName, save, useDates, type Dates } from "./dates";

const TABS = ["overview", "marketing", "sales", "website"] as const, NAMES = { overview: "Overview", marketing: "Marketing", sales: "Sales", website: "Website" };
type Sum = { currency: string; amount: number }[];
const sums = (l: Sum) => l.map((m) => cash(m.amount, m.currency)).join(" + "), percent = (n: number | null) => (n === null ? "" : `${n}%`);
const none = "Nothing in these dates.";

export function ReportsPage() {
  const { team } = useApp(), d = useDates(), tab = TABS.find((t) => t === d.param("tab")) ?? "overview", { busy, error, act } = useAct();
  return (
    <>
      <PageHeader title="Reports" subtitle="What changed, and what it led to" tabs={<Tabs value={tab} tabs={TABS.map((id) => ({ id, title: NAMES[id], href: d.address({ tab: id === "overview" ? null : id }) }))} />}>
        <DatesButton d={d} /><Button icon="download" disabled={busy} onClick={() => void act(async () => { const f = await call("reports.export", { team, tab, from: d.range.from, to: d.range.to, host: d.param("site") ?? undefined }); save(f.name, f.csv); })}>{busy ? "Preparing…" : "Export"}</Button>
      </PageHeader>
      <div className="relative min-h-0 flex-1 overflow-y-auto"><div className="flex max-w-[1200px] flex-col gap-4 p-gutter">{error && <Notice text={error} />}
        {tab === "overview" ? <Overview d={d} /> : tab === "marketing" ? <Marketing d={d} /> : tab === "sales" ? <Sales d={d} /> : <Website d={d} />}
      </div></div>
    </>
  );
}
const Counting = ({ p }: { p: { counting: boolean; unfinished: boolean; zone: string } }) => p.counting ? <Notice tone="amber" text="Still counting what happened before. These numbers grow for a few minutes." /> : <p className="text-meta text-fg-2">Days are counted in {p.zone.replaceAll("_", " ")}.{p.unfinished ? " Today isn’t over yet." : ""}</p>;
const Connect = ({ what, href }: { what: string; href: string }) => <div className="flex flex-col items-center gap-2 rounded-card border border-line-2 p-4 text-center"><p className="text-fg-2">Connect {what} to see this.</p><ButtonLink size="small" href={href}>Connect</ButtonLink></div>;
/** Adds dates to a path that understands them. */
const STEPS: Record<string, [string, "website" | "incoming" | "customers" | "deals", string]> = { visits: ["Visits", "website", "/app/visits"], answers: ["Form answers", "incoming", "/app/forms"], meetings: ["Meetings", "incoming", "/app/meetings"], deals: ["Deals", "deals", "/app/deals"], won: ["Won", "deals", "/app/deals"] };

function Overview({ d }: { d: Dates }) {
  const { team } = useApp(), { data: r, error } = useData("reports.overview", { team, from: d.range.from, to: d.range.to }, 60_000), was = (n: number) => (d.compare ? n : undefined);
  if (error && !r) return <Failed text={error.message} onAgain={() => refresh("reports.overview")} />; if (!r) return <Waiting text="Adding it all up" />;
  return (
    <>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Stat label="New people" value={count(r.people.n)} now={r.people.n} was={was(r.people.before)} good="up" href="/app/people" note={r.people.imported ? `And ${count(r.people.imported)} imported` : undefined} />
        {r.answers ? <Stat label="Form answers" value={count(r.answers.n)} now={r.answers.n} was={was(r.answers.before)} good="up" href="/app/forms" /> : <Connect what="Forms" href="/app/forms" />}
        {r.meetings ? <Stat label="Meetings" value={count(r.meetings.n)} now={r.meetings.n} was={was(r.meetings.before)} good="up" href="/app/meetings" /> : <Connect what="Meetings" href="/app/meetings" />}
        <Stat label="Clicked an email" value={count(r.clicks.n)} now={r.clicks.n} was={was(r.clicks.before)} good="up" href={d.address({ tab: "marketing" })} />
        <Stat label="Deals won" value={`${count(r.won.n)}${r.won.atLeast ? "+" : ""}`} now={r.won.n} was={was(r.won.before)} good="up" href={d.address({ tab: "sales" })} note={sums(r.won.money) || undefined} />
        {r.grade ? <Stat label="Website grade" value={letter(r.grade.score)} href={`/app/tests/${r.grade.uuid}`} note={`${r.grade.host} · ${Math.round(r.grade.score)} of 100${r.grade.before === null ? "" : `, was ${Math.round(r.grade.before)}`}`} /> : <div className="flex flex-col items-center gap-2 rounded-card border border-line-2 p-4 text-center"><p className="text-fg-2">Test a website to see its grade.</p><ButtonLink size="small" href="/app/tests/new">New test</ButtonLink></div>}
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Chart title="From a visit to a won deal" summary={r.funnel.map((s) => `${STEPS[s.id]?.[0] ?? s.id}: ${count(s.n)}`).join(", ")} head={["Step", "Number", "Of the step before"]} rows={r.funnel.map((s) => [STEPS[s.id]?.[0] ?? s.id, s.n, percent(s.share)])} empty={!r.funnel.some((s) => s.n) && none}
          note={r.funnel.some((s) => s.small) ? "Each step counts what happened in these dates, not the same people all the way. Some steps start from fewer than 30." : "Each step counts what happened in these dates, not the same people all the way."}><Funnel apart steps={r.funnel.map((s) => ({ id: s.id, label: STEPS[s.id]?.[0] ?? s.id, value: s.n, part: STEPS[s.id]?.[1], href: STEPS[s.id]?.[2] }))} /></Chart>
        <Chart title="New people each week" summary={`${count(r.people.n)} new people in these dates`} head={["Week from", "New people"]} rows={r.weeks.map((w) => [dayName(w.from), w.n])} empty={!r.people.n && none}><Line labels={r.weeks.map((w) => dayName(w.from))} series={[{ id: "people", label: "New people", part: "customers", values: r.weeks.map((w) => w.n) }]} /></Chart>
      </div><Counting p={r.period} />
    </>
  );
}

function Marketing({ d }: { d: Dates }) {
  const { team } = useApp(), { data: r, error } = useData("reports.marketing", { team, from: d.range.from, to: d.range.to }, 60_000);
  if (error && !r) return <Failed text={error.message} onAgain={() => refresh("reports.marketing")} />; if (!r) return <Waiting text="Adding up campaigns" />;
  const clicks = r.clicks.reduce((n, w) => n + w.n, 0);
  return (
    <>
      <section className="flex flex-col gap-2"><h2 className="text-section-title">How did each campaign do?</h2>{!r.campaigns.length ? <p className="rounded-card border border-line-2 py-8 text-center text-fg-2">No campaign was sent in these dates.</p> : (
        <div className="overflow-x-auto rounded-card border border-line-2"><table className="w-full"><thead className="text-left text-meta text-fg-2"><tr className="border-b border-line-2"><th className="py-2 pl-4 font-medium">Campaign</th>{["Sent", "Arrived", "Clicked", "Unsubscribed"].map((h) => <th key={h} className="pr-4 text-right font-medium">{h}</th>)}</tr></thead>
          <tbody>{r.campaigns.map((c) => <tr key={c.id} className="h-11 border-b border-line last:border-0 hover:bg-hover"><td className="max-w-72 py-1 pl-4 pr-3"><Link href={`/app/campaigns/${c.id}`} className="block truncate rounded-tiny font-medium hover:underline">{c.name}</Link><span className="text-meta text-fg-2">{day(c.at)}{c.small ? " · fewer than 30 people" : ""}</span></td><td className="pr-4 text-right tabular-nums">{count(c.sent)}</td><td className="pr-4 text-right tabular-nums">{count(c.delivered)}</td><td className="whitespace-nowrap pr-4 text-right tabular-nums">{count(c.clicked)} <span className="text-fg-2">{percent(c.clickedShare)}</span></td><td className="whitespace-nowrap pr-4 text-right tabular-nums">{count(c.stopped)} <span className="text-fg-2">{percent(c.stoppedShare)}</span></td></tr>)}</tbody></table></div>)}
        {r.campaignsTotal > r.campaigns.length && <p className="text-meta text-fg-2">The newest {r.campaigns.length} of {count(r.campaignsTotal)}.</p>}</section>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        {r.forms ? <Chart title="Which forms get answers?" summary={r.forms.map((f) => `${f.title}: ${f.n}`).join(", ")} head={["Form", "Answers"]} rows={r.forms.map((f) => [f.title, f.n])} empty={!r.forms.some((f) => f.n) && none}><Bars bars={r.forms.map((f) => ({ id: f.id, label: f.title, value: f.n, part: "incoming" as const, href: `/app/forms/${f.id}` }))} /></Chart> : <Connect what="Forms" href="/app/forms" />}
        <Chart title="Clicks each week" summary={`${count(clicks)} clicks in these dates`} head={["Week from", "Clicks"]} rows={r.clicks.map((w) => [dayName(w.from), w.n])} empty={!clicks && none}><Line labels={r.clicks.map((w) => dayName(w.from))} series={[{ id: "clicks", label: "Clicks", part: "marketing", values: r.clicks.map((w) => w.n) }]} /></Chart>
        <Chart title="Which segments are growing?" summary={r.segments.map((s) => `${s.name}: ${s.grew}`).join(", ")} head={["Segment", "People now", "Joined", "Left"]} rows={r.segments.map((s) => [s.name, s.people, s.joined, s.left])} empty={!r.segments.some((s) => s.joined || s.left) && "No segment changed in these dates."}><Bars bars={r.segments.filter((s) => s.joined).map((s) => ({ id: s.id, label: s.name, value: s.joined, text: `${count(s.joined)} joined${s.left ? `, ${count(s.left)} left` : ""}`, part: "marketing" as const, href: `/app/segments/${s.id}` }))} /></Chart>
      </div><Counting p={r.period} />
    </>
  );
}

function Sales({ d }: { d: Dates }) {
  const { team } = useApp(), { data: r, error } = useData("reports.sales", { team, from: d.range.from, to: d.range.to }, 120_000);
  if (error && !r) return <Failed text={error.message} onAgain={() => refresh("reports.sales")} />; if (!r) return <Waiting text="Adding up deals" />;
  const n = r.numbers, w = n.winRate;
  return (
    <>
      {r.problem && <Notice tone="amber" text={r.problem}><Button onClick={() => refresh("reports.sales")}>Try again</Button></Notice>}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Won" value={`${count(n.won)}${n.atLeast ? "+" : ""}`} note={sums(n.money) || undefined} />
        <Stat label="Win rate" value={w.n === null ? "None closed" : `${w.n}%`} note={w.n === null ? undefined : `Of ${plural(w.of, "closed deal")}${d.compare && w.before !== null ? `, was ${w.before}%` : ""}`} />
        <Stat label="Average deal" value={n.average.length ? sums(n.average) : "None yet"} />
        <Stat label="Days to win" value={n.daysToWin ? count(Math.round(n.daysToWin.n)) : "None yet"} note={n.daysToWin ? "Half were faster" : undefined} />
      </div>
      {w.small && w.n !== null && <Few text="Fewer than 30 closed deals, so the win rate can change a lot." />}
      <div className="grid items-start gap-4 lg:grid-cols-2">
        {r.open && <Chart title="Where are the open deals?" note="As they are now" summary={r.open.map((s) => `${s.label}: ${s.n}`).join(", ")} head={["Stage", "Deals", "Value"]} rows={r.open.map((s) => [s.label, s.n, count(s.amount)])} empty={!r.open.some((s) => s.n) && "No open deals."}><Bars sorted bars={r.open.map((s) => ({ id: s.stage ?? "none", label: s.label, value: s.n, text: s.amount ? `${count(s.n)} · ${count(s.amount)}` : count(s.n), part: "deals" as const, href: "/app/deals" }))} /></Chart>}
        {r.owners && <Chart title="Who won what?" summary={r.owners.map((o) => `${o.name}: ${o.n}`).join(", ")} head={["Person", "Won", "Value"]} rows={r.owners.map((o) => [o.name, o.n, sums(o.money)])} empty={!r.owners.length && none}><Bars bars={r.owners.map((o) => ({ id: o.name, label: o.name, value: o.n, text: [count(o.n), sums(o.money)].filter(Boolean).join(" · "), part: "deals" as const }))} /></Chart>}
        {r.reasons && <Chart title="Why were deals lost?" note={r.unsaid ? `${plural(r.unsaid, "lost deal")} without a reason` : undefined} summary={r.reasons.map((x) => `${x.text}: ${x.n}`).join(", ")} head={["Reason", "Deals"]} rows={r.reasons.map((x) => [x.text, x.n])} empty={!r.reasons.length && (n.lost ? "No reason was written down." : "No deal was lost in these dates.")}><Bars bars={r.reasons.map((x) => ({ id: x.text, label: x.text, value: x.n, part: "deals" as const }))} /></Chart>}
        <Chart title="Won each month" summary={`${count(n.won)} won in these dates`} head={["Month", "Won", "Value"]} rows={r.months.map((m) => [monthName(m.month), m.n, sums(m.money)])} empty={!n.won && none}>{r.months.length > 1 ? <Line labels={r.months.map((m) => monthName(m.month))} series={[{ id: "won", label: "Won", part: "deals", values: r.months.map((m) => m.n) }]} /> : <Bars bars={r.months.map((m) => ({ id: m.month, label: monthName(m.month), value: m.n, text: [count(m.n), sums(m.money)].filter(Boolean).join(" · "), part: "deals" as const }))} />}</Chart>
      </div>
    </>
  );
}

const RESULTS = { worked: ["green", "It worked"], unseen: ["blue", "Not seen again"], still: ["red", "Still there"], said: ["gray", "Not tested yet"] } as const, SEVERITY = ["critical", "high", "medium", "low"];
function Website({ d }: { d: Dates }) {
  const { team } = useApp(), { data: r, error } = useData("reports.website", { team, host: d.param("site") ?? undefined, from: d.range.from, to: d.range.to }, 60_000);
  if (error && !r) return <Failed text={error.message} onAgain={() => refresh("reports.website")} />; if (!r) return <Waiting text="Adding up tests" />;
  if (r.host === null) return <Empty icon="flask" title="No website tested yet" text="Test a website to see its grade over time."><ButtonLink kind="primary" href="/app/tests/new">New test</ButtonLink></Empty>;
  return (
    <>
      {r.hosts.length > 1 && <Select className="self-start" label="Website" value={r.host} options={r.hosts} title={(h) => h} onChange={(h) => d.set({ site: h })} />}
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Chart title="Grade over time" summary={r.grades.map((g) => `${day(g.at)}: ${Math.round(g.score)}`).join(", ")} head={["Test", "Score", "Grade"]} rows={r.grades.map((g) => [day(g.at), Math.round(g.score), letter(g.score)])} empty={!r.grades.length && "No full test in these dates."}>{r.grades.length > 1 ? <Line labels={r.grades.map((g) => dayName(new Date(g.at).toISOString().slice(0, 10)))} series={[{ id: "score", label: "Score of 100", part: "website", values: r.grades.map((g) => Math.round(g.score)) }]} /> : r.grades[0] && <p className="py-4 text-center"><span className="block text-figure">{letter(r.grades[0].score)}</span><span className="text-fg-2">One test, {day(r.grades[0].at)}. Test again to see a line.</span></p>}</Chart>
        <Chart title="Open problems, by how bad" note="As they are now" summary={r.problems.map((x) => `${x.severity}: ${x.n}`).join(", ")} head={["How bad", "Problems"]} rows={r.problems.map((x) => [x.severity, x.n])} empty={!r.problems.some((x) => x.n) && "No open problems."}><Bars sorted bars={[...r.problems].sort((a, b) => SEVERITY.indexOf(a.severity) - SEVERITY.indexOf(b.severity)).map((x) => ({ id: x.severity, label: x.severity.charAt(0).toUpperCase() + x.severity.slice(1), value: x.n, part: "website" as const, href: `/app/problems?site=${encodeURIComponent(r.host)}` }))} /></Chart>
      </div>
      <section className="flex flex-col gap-2"><h2 className="text-section-title">Did the fixes work?</h2>{!r.fixes.length ? <p className="rounded-card border border-line-2 py-8 text-center text-fg-2">Nothing was marked as fixed in these dates.</p> : (
        <div className="overflow-x-auto rounded-card border border-line-2"><table className="w-full"><thead className="text-left text-meta text-fg-2"><tr className="border-b border-line-2"><th className="py-2 pl-4 font-medium">Problem</th><th className="pr-4 font-medium">Fixed</th><th className="pr-4 font-medium">Result</th><th className="whitespace-nowrap pr-4 text-right font-medium">Visits before and after</th></tr></thead>
          <tbody>{r.fixes.map((f) => { const [tone, text] = RESULTS[f.result]; return <tr key={`${f.problem}${f.at}`} className="h-11 border-b border-line last:border-0"><td className="max-w-80 py-1 pl-4 pr-3"><span className="line-clamp-2">{f.title}</span></td><td className="whitespace-nowrap pr-4 text-fg-2">{day(f.at)}</td><td className="pr-4"><Tag tone={tone} text={text} /></td><td className="whitespace-nowrap pr-4 text-right tabular-nums">{f.visits ? <>{count(f.visits.before)} → {count(f.visits.after)}{(f.visits.unfinished || f.visits.small) && <span className="block text-meta text-fg-2">{f.visits.unfinished ? "Still counting" : "Too few to tell"}</span>}</> : <span className="text-fg-3">Not counted</span>}</td></tr>; })}</tbody></table></div>)}</section>
    </>
  );
}
