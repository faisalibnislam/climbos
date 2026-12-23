"use client";
// Every problem the tests found, followed from test to test until it is fixed.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { chatApp, estimate, kindOf, likelyVisit, problemId, title, type Finding, type FindingArea, type ModelUse, type Run, type Severity, type Subject } from "@climbos/engine";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { useRunHost, useWords } from "@/lib/test-types";
import { day, DOLLAR, money, plural } from "@/lib/format";
import { Button, ButtonLink, Card, Empty, type IconName, Notice, Pad, PageHeader, Scroll, Select, Sheet, Tabs, Tag, Waiting } from "@/ui/kit";
import { useApp, spends } from "./app";
import { Owner } from "./finding-owner";
import { statusLine } from "./report-findings-extra";
import { RunOn, useLocalMcp } from "./chat-app";
import { useMacInfo } from "@/lib/mac";
import { macSays, type MacInfo } from "./new-test-types";

type Problem = Answer<"problems.list">[number];
export const severity: Record<Severity, { icon: IconName; tone: "red" | "amber" | "gray" }> = { critical: { icon: "octagon-exclamation", tone: "red" }, high: { icon: "triangle-exclamation", tone: "red" }, medium: { icon: "circle-exclamation", tone: "amber" }, low: { icon: "circle-info", tone: "gray" } };
const order: Severity[] = ["critical", "high", "medium", "low"];

/** Where a problem stands, in words that don't claim more than is known. */
function standing(p: Problem) {
  if (p.state === "fixed") return p.how === "measured" ? `Fixed. climbOS measured it on ${day(p.changed!)}.` : `Marked as fixed on ${day(p.changed!)}.`;
  const seen = p.times > 1 ? `Seen in ${p.times} tests since ${day(p.first)}.` : `First seen ${day(p.first)}.`;
  return `${p.back ? "It was marked as fixed, and a later test saw it again. " : ""}${seen}${p.missed ? ` ${p.missed === 1 ? "The last test" : `The last ${p.missed} tests`} didn’t see it, which isn’t proof that it’s gone.` : ""}`;
}

/**
 * Asks before it spends: the same visitors look for one problem again. A report a chat app made is retested by that chat app
 * unless the person picks credit; without local MCP here it says plainly that the retest uses credit.
 * `made.with`: the chat app that made the report, null for climbOS's own Claude. Without `made` the report is looked up.
 */
/** What the Retest sheet asks for. A test of anything but a website goes back to a Mac only when that Mac app said it plays it. */
export const retestArgs = ({ info, chat, ...at }: { team: Parameters<typeof call<"tests.retest">>[1]["team"]; uuid: string; finding: string; chat: string | null; info: MacInfo }) =>
  ({ ...at, chat, credit: !chat, ...macSays(info) });
type Tested = { subject?: Pick<Subject, "type"> };
/** What a retest is expected to cost in dollars, by how long a visit of its kind is. Credit costs half again; climbOS's own people see Anthropic's price. */
export const retestCost = (t: { use: ModelUse; pays: string }, count: number, staff: boolean, setup: Tested) => estimate(t.use, count, likelyVisit(setup)) * (t.pays === "credit" && !staff ? 1.5 : 1);
/** `made`: what the caller already knows about the report, so it isn't fetched again. */
export function Retest({ uuid, finding, visitors, made: known, onClose }: { uuid: string; finding: string; visitors?: number; made?: { with: string | null; setup: Tested }; onClose: () => void }) {
  const { team, me } = useApp(), w = useWords(), router = useRouter(), { data: t } = useData("teams.get", { team }), { busy, error, act } = useAct(), count = Math.min(10, Math.max(3, visitors ?? 3));
  const { data: stored, error: lost } = useData("runs.get", known ? null : { team, uuid });
  const setup = known?.setup ?? (stored ? (JSON.parse(stored.body) as { setup: Tested & { visitorModel: string } }).setup : lost ? {} : undefined);
  const made = known ? known.with : stored ? chatApp((setup as { visitorModel: string }).visitorModel) : lost ? null : undefined;
  const mcp = useLocalMcp(), macInfo = useMacInfo(), [picked, setPicked] = useState<string | null | undefined>(undefined), chat = mcp?.canStart ? (picked !== undefined ? picked : made ?? null) : null;
  const cost = t && setup && retestCost(t, count, me.staff, setup);
  const start = () => act(async () => { const r = await call("tests.retest", retestArgs({ team, uuid, finding, chat, info: macInfo })); refresh("runs.list"); router.push(`/app/tests/${r.uuid}`); });
  return (
    <Sheet open title="Retest this problem" onClose={onClose} onSubmit={() => void start()} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" icon="play" disabled={busy || !t || made === undefined}>{busy ? "Starting…" : chat ? `Hand to ${chat}` : made ? "Start retest on credit" : "Start retest"}</Button></>}>
      <div className="flex flex-col gap-3">
        <p>{visitors ? `${plural(count, w.one)} from that test start on the same page again: those who hit the problem${visitors < 3 ? ", and others to make three" : ""}.` : `The ${w.many} who hit the problem start on the same page again, at least three of them.`}</p>
        <p className="text-fg-2">The report says whether anyone saw it this time. When climbOS can measure the problem, it checks that too.</p>
        {mcp?.canStart && <div className="flex items-center justify-between gap-3"><span className="font-medium">Done by</span><RunOn value={chat} also={made} onChange={setPicked} /></div>}
        {made && !chat && <Notice tone="amber" text={`${made} made this report. This retest uses the team’s credit instead.`} />}
        <p className="text-fg-2">{chat ? `${chat} plays the ${w.many} and writes the report on your own plan, with no credit.` : cost ? `Estimated cost: about ${money(cost * DOLLAR)}${visitors ? "" : " or more"}.` : "Working out the cost…"}</p>
        {error && <Notice text={error} />}
      </div>
    </Sheet>
  );
}

/** Under a finding: what earlier tests said about it, and what can be done now. */
export function Follow({ run, id, finding: f }: { run: Run; id: string; finding: Finding }) {
  const { team, role } = useApp(), host = useRunHost(run), { data } = useData("problems.list", host ? { team, host } : null), { busy, error, act } = useAct(), [asks, setAsks] = useState(false), p = data?.find((x) => x.key === problemId(run, f));
  // Each searcher sees other headlines, so an ad's finding is checked with Fix and test again or a new test.
  if (run.setup.quick || run.setup.condition || kindOf(run.setup).rotates) return null;
  return (
    <div className="flex flex-col gap-2 pt-1">
      {p && <p className="text-meta text-fg-2">{p.state === "fixed" ? standing(p) : statusLine(p)}</p>}
      {p && <Owner p={p} />}
      {spends(role) && <div className="flex flex-wrap gap-2">
        <Button size="small" icon="arrows-rotate" onClick={() => setAsks(true)}>Retest this</Button>
        {p && <Button size="small" icon={p.state === "fixed" ? undefined : "circle-check"} disabled={busy} onClick={() => void act(async () => { await call("problems.mark", { team, key: p.key, fixed: p.state !== "fixed" }); refresh("problems.list"); })}>{p.state === "fixed" ? "Not fixed" : "Mark as fixed"}</Button>}
      </div>}
      {error && <Notice text={error} />}
      {asks && <Retest uuid={id} finding={f.id} visitors={f.visitors.length} made={{ with: chatApp(run.setup.visitorModel), setup: run.setup }} onClose={() => setAsks(false)} />}
    </div>
  );
}

function One({ p }: { p: Problem }) {
  const { team, role } = useApp(), { busy, error, act } = useAct(), [asks, setAsks] = useState(false), look = severity[p.severity as Severity] ?? severity.low;
  return (
    <Pad className="flex flex-wrap items-start gap-x-6 gap-y-3">
      <div className="flex min-w-0 flex-1 basis-80 flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2"><Tag text={title("severity", p.severity)} icon={look.icon} tone={look.tone} /><span className="text-meta text-fg-2">{title("finding", p.area as FindingArea)}</span></div>
        <Link href={`/app/tests/${p.run}?tab=findings#${p.finding}`} className="font-semibold hover:underline">{p.title}</Link>
        <p className="text-meta text-fg-2">{standing(p)}</p>
        <Owner p={p} compact />
        {error && <Notice text={error} />}
      </div>
      {spends(role) && <div className="flex gap-2">
        {p.state === "open" && <Button size="small" icon="arrows-rotate" onClick={() => setAsks(true)}>Retest</Button>}
        <Button size="small" icon={p.state === "fixed" ? undefined : "circle-check"} disabled={busy} onClick={() => void act(async () => { await call("problems.mark", { team, key: p.key, fixed: p.state !== "fixed" }); refresh("problems.list"); })}>{p.state === "fixed" ? "Not fixed" : "Mark as fixed"}</Button>
      </div>}
      {asks && <Retest uuid={p.run} finding={p.finding} onClose={() => setAsks(false)} />}
    </Pad>
  );
}

export function Problems() {
  const { team, role } = useApp(), { data, error } = useData("problems.list", { team }, 20_000), { data: t } = useData("teams.get", { team }), [state, setState] = useState<"open" | "fixed">("open"), [host, setHost] = useState(""), [whose, setWhose] = useState<"" | "mine" | "nobody">("");
  const me = t?.people.find((x) => x.you)?.id, owned = (p: Problem) => (whose === "mine" ? p.owner === me : whose === "nobody" ? p.owner === null : true);
  const count = (s: string) => (data ?? []).filter((p) => p.state === s).length, hosts = [...new Set((data ?? []).map((p) => p.host))].sort(), shown = (data ?? []).filter((p) => p.state === state && (!hosts.includes(host) || p.host === host) && owned(p)), filtered = whose !== "" || hosts.includes(host);
  return (
    <>
      <PageHeader title="Problems" subtitle="What your tests found, followed until it is fixed" tabs={<Tabs tabs={[{ id: "open", title: `Open${data ? ` (${count("open")})` : ""}` }, { id: "fixed", title: `Fixed${data ? ` (${count("fixed")})` : ""}` }]} value={state} onChange={setState} />}>
        {(whose !== "" || (data ?? []).some((p) => p.owner !== null)) && <Select label="Owner" value={whose} options={["", "mine", "nobody"] as const} title={(w) => (w === "mine" ? "Mine" : w === "nobody" ? "No owner" : "Anyone’s")} onChange={setWhose} className="w-36" />}
        {hosts.length > 1 && <Select label="Website" value={hosts.includes(host) ? host : ""} options={["", ...hosts]} title={(h) => h || "All websites"} onChange={setHost} className="w-52" />}
      </PageHeader>
      <Scroll center={!error && !!data && !shown.length}>
        {error ? <Notice text={error.message} /> : !data ? <Waiting text="Loading problems" /> : !data.length ? <Empty icon="circle-check" title="No problems yet" text="Findings from every full test of your websites are kept here.">{spends(role) && <ButtonLink kind="primary" href="/app/new">New test</ButtonLink>}</Empty>
          : !shown.length && filtered && count(state) > 0 ? <Empty icon="circle-exclamation" title="No problem matches" text={`${plural(count(state), `${state} problem`)} for other owners or websites.`}><Button onClick={() => { setWhose(""); setHost(""); }}>Clear filters</Button></Empty>
          : !shown.length ? <Empty icon="circle-check" title={state === "open" ? "Nothing open" : "Nothing fixed yet"} text={state === "open" ? "Every problem your tests found is marked as fixed." : "Mark a problem as fixed, or let a retest measure it."} />
          : <div className="flex flex-col gap-6">{hosts.filter((h) => shown.some((p) => p.host === h)).map((h) => <Card key={h} title={h}>{shown.filter((p) => p.host === h).sort((a, b) => order.indexOf(a.severity as Severity) - order.indexOf(b.severity as Severity) || b.last - a.last).map((p) => <One key={p.key} p={p} />)}</Card>)}</div>}
      </Scroll>
    </>
  );
}
