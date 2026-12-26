"use client";
// Every problem the tests found, followed from test to test until it is fixed.
export { severity } from "./problem-looks";
import { severity, statusLine } from "./problem-looks";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useContext, useEffect, useId, useMemo, useState } from "react";
import { chatApp, kindOf, likelyVisit, problemId, title, type Finding, type FindingArea, type Run, type Severity, type Subject } from "@climbos/engine";
import { siteCost, type Costs } from "@/lib/more-cost";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { useRunHost, useWords } from "@/lib/test-types";
import { twins } from "@/lib/alike";
import { about, day, plural } from "@/lib/format";
import { usePhone } from "@/lib/phone";
import { bare, fixText, worstFirst } from "@/lib/website";
import { Button, ButtonLink, Card, Copy, cx, Empty, Icon, type IconName, Notice, Pad, PageHeader, Scroll, Select, Sheet, Tabs, Tag, textLink, Waiting } from "@/ui/kit";
import { useApp, spends, TestAgain } from "./app";
import { MOST_REPORTS, offSite, ReportCard } from "./latest-report";
import { Owner } from "./finding-owner";
import { Joined, SameAs } from "./problem-same";
import { RunOn, useLocalMcp } from "./chat-app";
import { useMacInfo } from "@/lib/mac";
import { macSays, type MacInfo } from "@/lib/mac-says";
import { useCalled } from "@/lib/use-called";

type Problem = Answer<"problems.list">[number];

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
/** What a retest is expected to cost, by how long a visit of its kind is. 1 is 100 credits. */
export const retestCost = (t: { costs: Costs }, count: number, setup: Tested) => siteCost(t.costs, count, likelyVisit(setup));
/** `made`: what the caller already knows about the report, so it isn't fetched again. */
export function Retest({ uuid, finding, visitors, made: known, onClose }: { uuid: string; finding: string; visitors?: number; made?: { with: string | null; setup: Tested }; onClose: () => void }) {
  const { team, me } = useApp(), w = useWords(), router = useRouter(), { data: t } = useData("teams.get", { team }), { busy, error, act } = useAct(), count = Math.min(10, Math.max(3, visitors ?? 3));
  const { data: stored, error: lost } = useData("runs.get", known ? null : { team, uuid });
  const setup = known?.setup ?? (stored ? (JSON.parse(stored.body) as { setup: Tested & { visitorModel: string } }).setup : lost ? {} : undefined);
  const made = known ? known.with : stored ? chatApp((setup as { visitorModel: string }).visitorModel) : lost ? null : undefined;
  const mcp = useLocalMcp(), macInfo = useMacInfo(), [picked, setPicked] = useState<string | null | undefined>(undefined), chat = mcp?.canStart ? (picked !== undefined ? picked : made ?? null) : null;
  const cost = t && setup && retestCost(t, count, setup);
  const start = () => act(async () => { const r = await call("tests.retest", retestArgs({ team, uuid, finding, chat, info: macInfo })); refresh("runs.list"); router.push(`/app/tests/${r.uuid}`); });
  return (
    <Sheet open title="Retest this problem" onClose={onClose} onSubmit={() => void start()} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" icon="play" disabled={busy || !t || made === undefined}>{busy ? "Starting…" : chat ? `Hand to ${chat}` : made ? "Start retest on credit" : "Start retest"}</Button></>}>
      <div className="flex flex-col gap-3">
        <p>{visitors ? `${plural(count, w.one)} from that test start on the same page again: those who hit the problem${visitors < 3 ? ", and others to make three" : ""}.` : `The ${w.many} who hit the problem start on the same page again, at least three of them.`}</p>
        <p className="text-fg-2">The report says whether anyone saw it this time. When climbOS can measure the problem, it checks that too.</p>
        {mcp?.canStart && <div className="flex items-center justify-between gap-3"><span className="font-medium">Done by</span><RunOn value={chat} also={made} onChange={setPicked} /></div>}
        {made && !chat && <Notice tone="amber" text={`${made} made this report. This retest uses the team’s credit instead.`} />}
        <p className="text-fg-2">{chat ? `${chat} plays the ${w.many} and writes the report on your own plan, with no credits.` : cost ? `It takes ${about(cost)}${visitors ? "" : " or more"}.` : "Working out the cost…"}</p>
        {error && <Notice text={error} />}
      </div>
    </Sheet>
  );
}

/** Under a finding: what earlier tests said about it, and what can be done now. */
export function Follow({ run, id, finding: f }: { run: Run; id: string; finding: Finding }) {
  const { team, role } = useApp(), host = useRunHost(run), { data } = useData("problems.list", host ? { team, host } : null), { busy, error, act } = useAct(), [asks, setAsks] = useState(false), testAgain = useContext(TestAgain), own = problemId(run, f), p = data?.find((x) => x.key === own || x.joined?.some((j) => j.key === own));
  // Each searcher sees other headlines, so an ad's finding is checked with Fix and test again or a new test.
  if (run.setup.quick || run.setup.condition || kindOf(run.setup).rotates) return null;
  return (
    <div className="flex flex-col gap-2 pt-1">
      {p && <p className="text-meta text-fg-2">{p.state === "fixed" ? standing(p) : statusLine(p)}</p>}
      {p && <Owner p={p} />}
      {spends(role) && <div className="flex flex-wrap gap-2">
        {/* A retest visits the website as it is now. An email or a document would be played as it was, so its new version is a new test. */}
        {!run.setup.subject ? <Button size="small" icon="arrows-rotate" onClick={() => setAsks(true)}>Retest this</Button> : testAgain && <Button size="small" icon="arrows-rotate" onClick={testAgain}>Test the new version</Button>}
        {p && <Button size="small" icon={p.state === "fixed" ? undefined : "circle-check"} disabled={busy} onClick={() => void act(async () => { await call("problems.mark", { team, key: p.key, fixed: p.state !== "fixed" }); refresh("problems.list"); })}>{p.state === "fixed" ? "Not fixed" : "Mark as fixed"}</Button>}
      </div>}
      {error && <Notice text={error} />}
      {asks && <Retest uuid={id} finding={f.id} visitors={f.visitors.length} made={{ with: chatApp(run.setup.visitorModel), setup: run.setup }} onClose={() => setAsks(false)} />}
    </div>
  );
}

/** How many people hit it in the report that saw it last. Asked for only when someone opens a problem, because it comes with the whole report. */
function Hit({ p }: { p: Problem }) {
  const { team } = useApp(), { data } = useData("runs.get", { team, uuid: p.run }), n = useMemo(() => (data ? hitBy(data.body, p.finding) : null), [data, p.finding]);
  return n ? <p className="flex items-center gap-2 text-fg-2"><Icon name="users" size={14} className="text-fg-3" />{n.hit} of {n.of} people hit it in the test of {day(p.last)}.</p> : null;
}
/** Reads who hit a finding out of a stored report. Null when the report doesn't say. */
export function hitBy(body: string, finding: string): { hit: number; of: number } | null {
  try {
    const run = JSON.parse(body) as { setup?: { personas?: unknown[] }; analysis?: { findings?: { id: string; visitors?: string[] }[] } }, hit = run.analysis?.findings?.find((f) => f.id === finding)?.visitors?.length, of = run.setup?.personas?.length;
    return hit && of && hit <= of ? { hit, of } : null;
  } catch { return null; }
}

/** One problem: what it is, how to fix it, and what to do next. The one to start with is open from the beginning, and says its website. */
function One({ p, first, others }: { p: Problem; first?: boolean; /** Whether its website has another open problem, which it could be the same as, and whether one sounds like it. */ others?: "some" | "alike" | null }) {
  const { team, role } = useApp(), { busy, error, act } = useAct(), [asks, setAsks] = useState(false), [same, setSame] = useState(false), [open, setOpen] = useState(Boolean(first)), look = severity[p.severity as Severity] ?? severity.low, id = useId();
  return (
    <Pad className="flex flex-col gap-3">
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1"><Tag text={title("severity", p.severity)} icon={look.icon} tone={look.tone} /><span className="text-meta text-fg-2">{title("finding", p.area as FindingArea)}{first ? ` · ${p.host}` : ""}</span></div>
        <Link href={`/app/tests/${p.run}?tab=findings#${p.finding}`} className={cx("self-start font-semibold hover:underline", first && "text-title")}>{p.title}</Link>
        <p className="text-meta text-fg-2">{standing(p)}</p>
      </div>
      {open && <div id={id} className="flex flex-col gap-2 rounded-control bg-surface-2 p-3.5">
        {p.fix && <><p className="font-medium">How to fix it</p><p className="max-w-[72ch] whitespace-pre-line text-pretty">{p.fix}</p></>}
        <Hit p={p} />
        <Joined p={p} may={spends(role)} />
        <Link href={`/app/tests/${p.run}?tab=findings#${p.finding}`} className={cx(textLink, "self-start")}>See it in the report</Link>
      </div>}
      <div className="flex flex-wrap items-center gap-2">
        {!first && <Button aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}><Icon name="chevron-right" size={11} className={cx("text-fg-3", open && "rotate-90")} />How to fix it</Button>}
        {open && p.fix && p.state === "open" && <Copy text={fixText(p)} label="Copy the fix" kind={first ? "primary" : undefined} />}
        {spends(role) && <>
          {open && p.state === "open" && <Button icon="arrows-rotate" onClick={() => setAsks(true)}>Test again</Button>}
          <Button icon={p.state === "fixed" ? undefined : "circle-check"} disabled={busy} onClick={() => void act(async () => { await call("problems.mark", { team, key: p.key, fixed: p.state !== "fixed" }); refresh("problems.list", "projects.list"); })}>{p.state === "fixed" ? "Not fixed" : "Mark as fixed"}</Button>
          {others && (open || others === "alike") && p.state === "open" && <Button kind="ghost" onClick={() => setSame(true)}>Same as…</Button>}
        </>}
        <span className="sm:ml-auto"><Owner p={p} compact /></span>
      </div>
      {error && <Notice text={error} />}
      {asks && <Retest uuid={p.run} finding={p.finding} onClose={() => setAsks(false)} />}
      {same && <SameAs p={p} onClose={() => setSame(false)} />}
    </Pad>
  );
}

const FEW = 5;
/** The websites with problems, as buttons while there are few, and as a menu when there are more. */
function Sites({ hosts, count, value, onChange }: { hosts: string[]; count: (host: string) => number; value: string; onChange: (host: string) => void }) {
  const name = useCalled();
  const phone = usePhone();
  if (hosts.length < 2) return null;
  if (hosts.length > (phone ? 2 : FEW)) return <Select label="Project" value={value} options={["", ...hosts]} title={(h) => `${h ? name(h) : "All projects"} (${count(h)})`} onChange={onChange} className="w-64" />;
  return <div role="group" aria-label="Project" className="flex flex-wrap gap-1.5">{["", ...hosts].map((h) => <button key={h} type="button" aria-pressed={value === h} onClick={() => onChange(h)} className={cx("h-9 max-w-full truncate rounded-control border px-3 font-medium", value === h ? "border-leaf bg-lime-soft text-fg" : "border-line-2 text-fg-2 hover:bg-hover hover:text-fg")}>{h ? name(h) : "All projects"} <span className="font-normal tabular-nums">{count(h)}</span></button>)}</div>;
}

export function Problems() {
  const name = useCalled(), { team, role } = useApp(), asked = useSearchParams().get("site"), { data, error } = useData("problems.list", { team }, 20_000), { data: t } = useData("teams.get", { team }), [state, setState] = useState<"open" | "fixed">("open"), [host, setHost] = useState(asked ?? ""), [whose, setWhose] = useState<"" | "mine" | "nobody">("");
  useEffect(() => { if (asked) setHost(asked); }, [asked]);
  const same = useMemo(() => { const open = (data ?? []).filter((p) => p.state === "open"); return new Set([...new Set(open.map((p) => p.host))].flatMap((h) => [...twins(open.filter((p) => p.host === h))])); }, [data]);
  const all = data ?? [], me = t?.people.find((x) => x.you)?.id, owned = (p: Problem) => (whose === "mine" ? p.owner === me : whose === "nobody" ? p.owner === null : true);
  const of = (s: string) => all.filter((p) => p.state === s), hosts = [...new Set(all.map((p) => p.host))].sort(), site = hosts.find((h) => bare(h) === bare(host)) ?? "", here = (h: string) => of(state).filter((p) => (!h || p.host === h) && owned(p));
  // Tests that aren't of a website: their newest report stands here, since its problems aren't followed.
  const { data: projects, error: lost } = useData("projects.list", { team }), ours = (projects ?? []).filter((s) => !s.archived && !s.competitor && (!host || bare(s.host) === bare(host))), reports = state === "open" && whose === "" ? ours.filter((s) => s.report) : [], unsaid = ours.some(offSite);
  // A website asked for by a link that has no problems says so, instead of showing the others'.
  const shown = (host && !site ? [] : here(site)).sort(worstFirst), filtered = whose !== "" || host !== "", first = state === "open" ? shown[0] : undefined, rest = first ? shown.slice(1) : shown, clear = () => { setWhose(""); setHost(""); }, more = (p: Problem) => (same.has(p.key) ? "alike" as const : all.some((x) => x.host === p.host && x.state === "open" && x.key !== p.key) ? "some" as const : null);
  return (
    <>
      <PageHeader title="Problems" subtitle={first ? "Start at the top. The worst problem comes first." : "What your tests found, followed until it is fixed"} tabs={<Tabs tabs={[{ id: "open", title: `Open${data && (of("open").length || !unsaid) ? ` (${of("open").length})` : ""}` }, { id: "fixed", title: `Fixed${data ? ` (${of("fixed").length})` : ""}` }]} value={state} onChange={setState} />} />
      <Scroll center={!error && !!data && !all.length && !reports.length}>
        {error ? <Notice text={error.message} /> : !data || (projects === undefined && !lost) ? <Waiting text="Loading problems" /> : !all.length && !reports.length ? unsaid ? <Empty icon="clock" title="Your newest test has no report" text="What people stumbled over is listed here once a report is written." /> : <Empty icon="circle-check" title="No problems yet" text="When a full test of a website finishes, what people stumbled over is listed here with a fix for each.">{spends(role) && <ButtonLink kind="primary" href="/app/new">Test a website</ButtonLink>}</Empty>
          : <div className="flex flex-col gap-6">
            {(hosts.length > 1 || whose !== "" || all.some((p) => p.owner !== null)) && <div className="flex flex-wrap items-center gap-2">
              <Sites hosts={hosts} count={(h) => here(h).length} value={site || host} onChange={setHost} />
              {(whose !== "" || all.some((p) => p.owner !== null)) && <Select label="Owner" value={whose} options={["", "mine", "nobody"] as const} title={(w) => (w === "mine" ? "Mine" : w === "nobody" ? "No owner" : "Anyone’s")} onChange={setWhose} className="w-36 sm:ml-auto" />}
            </div>}
            {!shown.length && (reports.length > 0 || (state === "open" && unsaid && !whose)) ? null : !shown.length ? (filtered && of(state).length > 0 ? <Empty icon="circle-check" title={host && !whose ? `Nothing ${state === "open" ? "open" : "fixed yet"} on ${name(site || host)}` : "No problem matches"} text={`${plural(of(state).length, `${state} problem`)} for other ${whose ? "owners or projects" : "projects"}.`}><Button kind="primary" onClick={clear}>Clear filters</Button></Empty>
              : state === "open" ? <Empty icon="circle-check" title="Nothing left to fix" text="Every problem your tests found is marked as fixed. A new test shows whether the fixes work.">{spends(role) && <ButtonLink kind="primary" href="/app/new">New test</ButtonLink>}</Empty>
              : <Empty icon="circle-check" title="Nothing fixed yet" text="A problem moves here when you mark it as fixed, or when a new test measures that it’s gone."><Button kind="primary" onClick={() => setState("open")}>See open problems</Button></Empty>)
              : <>
                {first && <Card title={rest.length ? "Fix this first" : "The last one"}><One key={first.key} p={first} first others={more(first)} /></Card>}
                {hosts.filter((h) => rest.some((p) => p.host === h)).map((h) => { const mine = rest.filter((p) => p.host === h); return <Card key={h} title={name(h)} action={<span className="text-meta tabular-nums text-fg-2">{first?.host === h ? `${mine.length} more` : plural(mine.length, "problem")}</span>}>{mine.map((p) => <One key={p.key} p={p} others={more(p)} />)}</Card>; })}
              </>}
            {reports.slice(0, MOST_REPORTS).map((s) => <ReportCard key={s.host} host={s.host} report={s.report!} named />)}
            {reports.length > MOST_REPORTS && <p className="text-fg-2">{plural(reports.length - MOST_REPORTS, "more project has", "more projects have")} a newer report. <Link href="/app/projects" className={textLink}>Open Projects</Link></p>}
          </div>}
      </Scroll>
    </>
  );
}
