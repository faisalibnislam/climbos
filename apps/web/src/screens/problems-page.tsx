"use client";
// Every problem the tests found, followed from test to test until it is fixed: in a list, worst first, with the chosen one, its fix and its proof beside it.
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { everyVisit, title, type FindingArea, type Run, type Severity, type SubjectType, type Visit } from "@climbos/engine";
import { twins } from "@/lib/alike";
import { useData, type Answer } from "@/lib/call";
import { day, plural } from "@/lib/format";
import { typeLook } from "@/lib/type-looks";
import { useCalled } from "@/lib/use-called";
import { bare, fixText, worstFirst } from "@/lib/website";
import { Button, ButtonLink, Copy, cx, Empty, Icon, Menu, Notice, PageHeader, Scroll, Tabs, Tag, textLink, Waiting } from "@/ui/kit";
import { LetterRow, LetterTitle, Mail } from "@/ui/mail";
import { spends, useApp } from "./app";
import { dueText, Owner, overdue } from "./finding-owner";
import { calledReport, gradeOf, offSite, ReportCard, type OtherReport } from "./latest-report";
import { useMarked } from "./problem-item";
import { Joined, SameAs } from "./problem-same";
import { hitBy, Retest, severity, standing } from "./problems";
import { usePref } from "./project-bits";
import { Happened, Severe } from "./report-problems";

type Problem = Answer<"problems.list">[number];
type Entry = { id: string; name: string; p?: Problem; report?: { host: string; report: OtherReport } };
type Sort = "worst" | "newest" | "project";
const SORT: Record<Sort, string> = { worst: "Worst first", newest: "Newest first", project: "By project" };
const WHOSE = { "": "Anyone’s", mine: "Mine", nobody: "No owner" } as const;
/** How many rows are drawn at once. */
const ROWS = 100;

/** What people met and said, from the report that saw the problem last. It comes with the whole report, so it is asked for once someone stays on the problem. */
function Proof({ p }: { p: Problem }) {
  const { team } = useApp(), router = useRouter(), [stays, setStays] = useState(false), { data, error } = useData("runs.get", stays ? { team, uuid: p.run } : null);
  useEffect(() => { const t = setTimeout(() => setStays(true), 250); return () => clearTimeout(t); }, []);
  const seen = useMemo(() => { if (!data) return null; try { const r = JSON.parse(data.body) as Run, run = { ...r, visits: everyVisit(r.setup, data.visits.map((v) => JSON.parse(v.body) as Visit)) }, finding = run.analysis?.findings.find((f) => f.id === p.finding); return finding ? { run, finding } : null; } catch { return null; } }, [data, p.finding]);
  const n = useMemo(() => (data ? hitBy(data.body, p.finding) : null), [data, p.finding]);
  if (error) return null;
  if (!data) return <Waiting text="Reading the report" />;
  return <>
    {n && <p className="flex items-center gap-2 text-fg-2"><Icon name="users" size={14} className="text-fg-3" />{n.hit} of {n.of} people hit it in the test of {day(p.last)}.</p>}
    {seen && <Happened run={seen.run} id={p.run} finding={seen.finding} onStep={(v, step) => router.push(`/app/tests/${p.run}?tab=visitors&visitor=${v}&step=${step}`)} />}
  </>;
}
/** One problem: how to fix it first, then what happened, who is on it, and what it was joined with. */
function One({ p, others, mark }: { p: Problem; /** Whether its website has another open problem, which it could be the same as. */ others: boolean; mark: (p: Problem, fixed: boolean) => void }) {
  const { role } = useApp(), may = spends(role), name = useCalled(), [asks, setAsks] = useState(false), [same, setSame] = useState(false), look = severity[p.severity as Severity] ?? severity.low, open = p.state === "open";
  return (
    <article className="flex min-w-0 max-w-[760px] flex-col gap-6">
      <header className="flex flex-col gap-2">
        <LetterTitle>{p.title}</LetterTitle>
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5"><Tag text={title("severity", p.severity)} icon={look.icon} tone={look.tone} /><span className="text-fg-2">{title("finding", p.area as FindingArea)} · {name(p.host)}</span></div>
        <p className="text-fg-2">{standing(p)}</p>
      </header>
      {p.fix && <section className="flex flex-col gap-3 rounded-card bg-lime-soft p-4"><div><h3 className="font-semibold">How to fix it</h3><p className="mt-1 whitespace-pre-line text-pretty">{p.fix}</p></div><div className="flex flex-wrap items-start gap-2">{open && <Copy text={fixText(p)} label="Copy the fix" kind="primary" />}{may && open && <Button icon="arrows-rotate" onClick={() => setAsks(true)}>Test again</Button>}</div></section>}
      <Proof p={p} />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line-2 pt-4">
        <Owner p={p} />
        {may && others && open && <Button kind="ghost" size="small" onClick={() => setSame(true)}>Same as…</Button>}
        <Link href={`/app/tests/${p.run}?tab=findings#${encodeURIComponent(p.finding)}`} className={cx(textLink, "font-medium sm:ml-auto")}>See it in the report</Link>
      </div>
      <Joined p={p} may={may} />
      {!open && may && <div><Button onClick={() => mark(p, false)}>Not fixed</Button></div>}
      {asks && <Retest uuid={p.run} finding={p.finding} onClose={() => setAsks(false)} />}
      {same && <SameAs p={p} onClose={() => setSame(false)} />}
    </article>
  );
}

type State = "open" | "fixed" | "aside";
export function Problems() {
  const name = useCalled(), { team, role } = useApp(), site = useSearchParams().get("site"), { data, error } = useData("problems.list", { team }, 20_000), { data: t } = useData("teams.get", { team }), { data: projects, error: lost } = useData("projects.list", { team }), { mark, told } = useMarked();
  const [state, setState] = useState<State>("open"), [host, setHost] = useState(site ?? ""), [whose, setWhose] = useState<keyof typeof WHOSE>(""), [sort, setSort] = usePref<Sort>("climbos.problems.sort", "worst"), [most, setMost] = useState(ROWS);
  useEffect(() => { if (site) setHost(site); }, [site]);
  useEffect(() => setMost(ROWS), [state, host, whose, sort]);
  // A project in the archive, or a competitor's website, isn't work for the team: the count beside Problems in the sidebar leaves them out too.
  const away = useMemo(() => new Set((projects ?? []).filter((s) => s.archived || s.competitor).map((s) => bare(s.host))), [projects]), watched = (projects ?? []).some((s) => s.competitor && !s.archived), archived = (projects ?? []).some((s) => s.archived);
  const same = useMemo(() => { const open = (data ?? []).filter((p) => p.state === "open"); return new Set([...new Set(open.map((p) => p.host))].flatMap((h) => [...twins(open.filter((p) => p.host === h))])); }, [data]);
  const all = data ?? [], me = t?.people.find((x) => x.you)?.id, of = (s: State) => all.filter((p) => (s === "aside" ? p.state === "open" && away.has(bare(p.host)) : p.state === s && !away.has(bare(p.host))));
  const owned = (p: Problem) => (whose === "mine" ? p.owner === me : whose === "nobody" ? p.owner === null : true), hosts = [...new Set(of(state).map((p) => p.host))].sort((a, b) => name(a).localeCompare(name(b))), here = (h: string) => of(state).filter((p) => (!h || bare(p.host) === bare(h)) && owned(p));
  const shown = here(host).sort(sort === "newest" ? (a, b) => b.last - a.last || worstFirst(a, b) : sort === "project" ? (a, b) => name(a.host).localeCompare(name(b.host)) || worstFirst(a, b) : worstFirst);
  // Tests that aren't of a website: their newest report stands here, since its problems aren't followed.
  const ours = (projects ?? []).filter((s) => !s.archived && !s.competitor && (!host || bare(s.host) === bare(host))), reports = state === "open" && whose === "" ? ours.filter((s) => s.report) : [], unsaid = ours.some(offSite), rows = shown.slice(0, most);
  const entries: Entry[] = [...rows.map((p) => ({ id: p.key, name: p.title, p })), ...reports.map((s) => ({ id: s.report!.uuid, name: calledReport(s.report!), report: { host: s.host, report: s.report! } }))];
  const several = hosts.length > 1 && !host, others = (p: Problem) => all.some((x) => x.host === p.host && x.state === "open" && x.key !== p.key), filtered = whose !== "" || host !== "", clear = () => { setWhose(""); setHost(""); }, asides = of("aside").length;
  const waits = !data || (projects === undefined && !lost), quiet = !entries.length;
  const row = (p: Problem) => <LetterRow fact={<Severe level={p.severity as Severity} />} side={<>{p.due !== null && <span className={cx("mr-2", overdue(p) && "font-medium text-amber")}>{dueText(p)}</span>}{several && sort !== "project" ? name(p.host) : p.back ? "Came back" : p.copy ? "Saved copy" : p.times > 1 ? `${p.times} tests` : null}</>} title={p.title} text={same.has(p.key) ? "Sounds the same as another one here." : p.fix} />;
  return (
    <>
      <PageHeader title="Problems" subtitle="What your tests found, followed until it is fixed" tabs={<Tabs tabs={[{ id: "open", title: "Open", ...(data && (of("open").length || !unsaid) ? { count: of("open").length } : {}) }, { id: "fixed", title: "Fixed", ...(data ? { count: of("fixed").length } : {}) }, ...(asides ? [{ id: "aside" as const, title: archived && watched ? "Archived and competitors" : watched ? "Competitors" : "Archived projects", count: asides }] : [])]} value={state} onChange={(s) => { setState(s); if (!site) setHost(""); }} />} />
      {error || waits || quiet ? <Scroll center={!error && !waits && quiet}>
        {error ? <Notice text={error.message} /> : waits ? <Waiting text="Loading problems" /> : <>{told}
          {filtered && of(state).length > 0 ? <Empty icon="circle-check" title={host && !whose ? `Nothing ${state === "fixed" ? "fixed yet" : "open"} on ${name(hosts.find((h) => bare(h) === bare(host)) ?? host)}` : "No problem matches"} text={`${plural(of(state).length, `${state === "fixed" ? "fixed" : "open"} problem`)} for other ${whose ? "owners or projects" : "projects"}.`}><Button kind="primary" onClick={clear}>Clear filters</Button></Empty>
            : unsaid && state === "open" ? <Empty icon="clock" title="Your newest test has no report" text="What people stumbled over is listed here once a report is written." />
            : !all.length ? <Empty icon="circle-check" title="No problems yet" text="When a full test of a website finishes, what people stumbled over is listed here with a fix for each.">{spends(role) && <ButtonLink kind="primary" href="/app/new">Test a website</ButtonLink>}</Empty>
            : state === "open" ? <Empty icon="circle-check" title="Nothing left to fix" text="Every problem your tests found is marked as fixed. A new test shows whether the fixes work.">{spends(role) && <ButtonLink kind="primary" href="/app/new">New test</ButtonLink>}</Empty>
            : <Empty icon="circle-check" title="Nothing fixed yet" text="A problem moves here when you mark it as fixed, or when a new test measures that it’s gone."><Button kind="primary" onClick={() => setState("open")}>See open problems</Button></Empty>}
        </>}
      </Scroll> : (
        <Mail key={state} label="Problems" notice={told} entries={entries} where={(e, at) => (e.p ? `${at + 1} of ${shown.length}` : "From the newest test")}
          tools={(e) => e.p?.state === "open" && spends(role) && <Button size="small" icon="circle-check" onClick={() => mark(e.p!, true)}>Mark as fixed</Button>}
          head={<>
            {hosts.length > 1 || host ? <Menu align="start" trigger={<Button kind="ghost" size="small" aria-label={`${host ? name(hosts.find((h) => bare(h) === bare(host)) ?? host) : "All projects"}, choose a project`} className="min-w-0"><span className="truncate">{host ? name(hosts.find((h) => bare(h) === bare(host)) ?? host) : "All projects"}</span><Icon name="chevron-down" size={9} className="text-fg-3" /></Button>} items={[{ title: `All projects (${here("").length})`, on: !host, onClick: () => setHost("") }, null, ...hosts.map((h) => ({ title: `${name(h)} (${here(h).length})`, on: bare(h) === bare(host), onClick: () => setHost(h) }))]} /> : <span className="px-2.5 text-meta text-fg-2">{plural(shown.length, "problem")}</span>}
            <Menu trigger={<Button kind="ghost" size="small" aria-label={`${whose ? WHOSE[whose] : SORT[sort]}, order and filter`} className="shrink-0">{whose ? WHOSE[whose] : SORT[sort]}<Icon name="chevron-down" size={9} className="text-fg-3" /></Button>} items={[...(Object.keys(SORT) as Sort[]).filter((s) => s !== "project" || hosts.length > 1).map((s) => ({ title: SORT[s], on: sort === s, onClick: () => setSort(s) })), ...(whose || all.some((p) => p.owner !== null) ? [null, ...(Object.keys(WHOSE) as (keyof typeof WHOSE)[]).map((w) => ({ title: WHOSE[w], on: whose === w, onClick: () => setWhose(w) }))] : [])]} />
          </>}
          list={(line, heading) => <>
            {sort === "project" && several ? hosts.filter((h) => rows.some((p) => p.host === h)).map((h) => <section key={h}>{heading(name(h), here(h).length)}<ul>{rows.filter((p) => p.host === h).map((p) => line({ id: p.key, name: p.title }, row(p)))}</ul></section>) : rows.length > 0 && <ul>{rows.map((p) => line({ id: p.key, name: p.title }, row(p)))}</ul>}
            {shown.length > rows.length && <div className="px-2.5 py-3"><Button size="small" onClick={() => setMost(most + ROWS)}>Show {Math.min(ROWS, shown.length - rows.length)} more</Button></div>}
            {reports.length > 0 && <section>{heading("From tests of other things", rows.length ? reports.length : undefined)}<ul>{reports.map((s) => line({ id: s.report!.uuid, name: calledReport(s.report!) }, <LetterRow fact={<><Icon name={typeLook(s.report!.subject as SubjectType).icon} size={12} />{typeLook(s.report!.subject as SubjectType).title}</>} side={name(s.host)} title={s.report!.name ?? s.report!.title ?? calledReport(s.report!)} text={`Tested ${day(s.report!.date)}. ${gradeOf(s.report!)}.`} />))}</ul></section>}
          </>}>
          {(e) => e.p ? <One key={e.p.key} p={e.p} others={others(e.p)} mark={mark} /> : <div className="max-w-[760px]"><ReportCard host={e.report!.host} report={e.report!.report} named /></div>}
        </Mail>
      )}
    </>
  );
}
