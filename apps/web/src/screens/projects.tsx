"use client";
// A project is one website, or only a name such as "Job search", and every test of it. This page and each project's own page organise them.
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { letter } from "@climbos/engine";
import { call, refresh, useAct, useData, whileRunning, type Answer } from "@/lib/call";
import { day, plural } from "@/lib/format";
import { bare, worstFirst } from "@/lib/website";
import { newestOther, siteGrades } from "@climbos/cloud/same";
import { Button, ButtonLink, Card, cx, Empty, Grade, Icon, IconButton, inlineLink, Menu, Notice, Pad, PADDED_FRAME, PageHeader, Row, Scroll, Search, Select, Sheet, Tabs, Tag, textLink, Waiting } from "@/ui/kit";
import { MOST_AUDIENCES } from "@climbos/cloud/audiences";
import { colorOf } from "@/lib/audience-colors";
import { blank, draft, manages, spends, useApp } from "./app";
import { AgreementCard } from "./agreement-card";
import { useSets } from "./sets";
import { Dashboard } from "./projects-dashboard";
import { PreviewSheet } from "./compare-extra";
import { ProjectPanel } from "./panel-card";
import { WebsiteTop } from "./website-top";
import { ReportCard } from "./latest-report";
import { ProblemItem, useMarked } from "./problem-item";
import { SiteTests } from "./site-tests";
import { useTestAgain } from "./test-again";
import { startIn } from "@/lib/home";
import { projectHref } from "@/lib/where";
import { called } from "@/lib/called";
import { isNamed } from "@climbos/cloud/named";
import { RenameProject } from "./rename-project";
import { endingSoon, SiteAccess, startOf } from "./site-access";
import { SORTS, type Sort, SORT_NAME, sortSites, useSort, Trend, DeleteConfirm, useSiteMenu, useNewTest, Columns, SiteRow, type Test, GRADES, type GradeFilter, FEW } from "./project-bits";

export * from "./project-bits";

export function Projects() {
  const q = useSearchParams(), { team, role } = useApp(), { data, error } = useData("projects.list", { team }, whileRunning);
  const [sort, setSort] = useSort(), [find, setFind] = useState(""), [view, setView] = useState<"active" | "archived" | "dashboard">(() => (q.get("view") === "dashboard" ? "dashboard" : "active")), [grade, setGrade] = useState<GradeFilter>("");
  const [picked, setPicked] = useState<Set<string>>(new Set()), [sheet, setSheet] = useState<"delete" | null>(null), { busy, error: failed, act } = useAct();
  const counts = { active: (data ?? []).filter((s) => !s.archived).length, archived: (data ?? []).filter((s) => s.archived).length };
  const shown = useMemo(() => {
    const q = find.trim().toLowerCase();
    return sortSites((data ?? []).filter((s) => (view === "archived") === s.archived && (!q || called(s).toLowerCase().includes(q))
      && (!grade || (grade === "none" ? s.grade === null : s.grade !== null && letter(s.grade) === grade))), sort);
  }, [data, find, view, grade, sort]);
  // Finding, filtering and choosing several are for long lists. With a few websites they would only be in the way.
  const many = (data ?? []).length > FEW || find !== "" || grade !== "";
  const chosen = shown.filter((s) => picked.has(s.host)), hosts = chosen.map((s) => s.host);
  const pick = (host: string, on: boolean) => setPicked((p) => { const n = new Set(p); if (on) n.add(host); else n.delete(host); return n; });
  useEffect(() => setPicked(new Set()), [view, team]);
  const archive = (archived: boolean) => act(async () => { await call("projects.set", { team, hosts, archived }); setPicked(new Set()); refresh("projects.list"); });
  const all = useMemo(() => sortSites(data ?? [], sort), [data, sort]), [dragging, setDragging] = useState<string | null>(null), moves = spends(role) && !find.trim() && !grade;
  /** Puts the dragged website before the one it was dropped on, and keeps that as the team's order. */
  const dropOn = (target: string) => {
    const from = dragging; setDragging(null);
    if (!from || from === target) return;
    const order = all.map((s) => s.host).filter((h) => h !== from); order.splice(order.indexOf(target), 0, from); setSort("custom");
    void act(async () => { await call("projects.reorder", { team, hosts: order }); refresh("projects.list"); });
  };
  return (
    <>
      <PageHeader title="Projects" subtitle="Everything you test, by website or by name, with the latest grade" tabs={data?.length ? <Tabs tabs={[{ id: "active", title: "Active", count: counts.active }, { id: "archived", title: "Archived", count: counts.archived }, { id: "dashboard", title: "Dashboard" }]} value={view} onChange={setView} /> : undefined} />
      <Scroll center={!error && !!data && !data.length}>
        {error ? <Notice text={error.message} /> : !data ? <Waiting text="Loading your projects" /> : !data.length ? <Empty icon="globe" title="No projects yet" text="Each website you test is kept here with all its tests. Emails, ads and documents can have a project that is only a name.">{spends(role) && <ButtonLink kind="primary" href="/app/new">New test</ButtonLink>}</Empty> : view === "dashboard" ? <Dashboard sites={data} /> : (
          <div className="flex flex-col gap-4">
            {many && <div className="flex flex-wrap items-center gap-2">
              <Search value={find} onChange={setFind} placeholder="Find a project" className="min-w-48 flex-1" />
              <Select label="Grade" value={grade} options={GRADES} title={(g) => (g === "" ? "Any grade" : g === "none" ? "No grade" : `Grade ${g}`)} onChange={setGrade} className="w-36" />
              <Select label="Sort" value={sort} options={SORTS} title={(s) => `Sort: ${SORT_NAME[s]}`} onChange={setSort} className="w-44" />
            </div>}
            {chosen.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 rounded-card border border-line-2 bg-surface-2 px-3 py-2">
                <span className="flex-1 font-medium">{plural(chosen.length, "project")} selected</span>
                <Button size="small" disabled={busy} onClick={() => void archive(view === "active")}>{view === "active" ? "Archive" : "Restore"}</Button>
                <Button size="small" disabled={busy} onClick={() => setSheet("delete")}>Delete…</Button>
                <Button size="small" kind="ghost" onClick={() => setPicked(new Set())}>Clear</Button>
              </div>
            )}
            {failed && <Notice text={failed} />}
            {!shown.length ? <Empty icon="globe" title={view === "archived" && !counts.archived ? "Nothing archived" : "No project matches"} text={view === "archived" && !counts.archived ? "Archived projects leave Home and the sidebar and wait here until you restore them." : "Try other filters, or clear the search."} />
              : <Card>
                  <div className="flex items-center gap-3 px-4 py-2 text-meta text-fg-2">{many && spends(role) && <button type="button" role="checkbox" aria-checked={chosen.length === shown.length} aria-label="Select all" onClick={() => setPicked(chosen.length === shown.length ? new Set() : new Set(shown.map((s) => s.host)))} className={cx("grid size-4 shrink-0 place-items-center rounded-tiny border", chosen.length === shown.length ? "border-leaf bg-leaf text-surface" : "border-line-3 bg-surface")}>{chosen.length === shown.length && <Icon name="check" size={10} />}</button>}<Columns /></div>
                  {shown.map((s) => <SiteRow key={s.host} s={s} picked={picked.has(s.host)} onPick={many && spends(role) ? (on) => pick(s.host, on) : undefined} drag={moves ? { on: dragging !== null, start: () => setDragging(s.host), end: () => setDragging(null), drop: () => dropOn(s.host) } : undefined} />)}
                </Card>}
            {data.some((s) => s.more) && <p className="text-meta text-fg-2">Some older tests aren’t counted here, and a project tested only then may be missing.</p>}
          </div>
        )}
      </Scroll>
      {sheet === "delete" && <DeleteConfirm hosts={hosts} tests={chosen.reduce((n, s) => n + s.tests, 0)} onClose={() => setSheet(null)} onDone={() => setPicked(new Set())} />}
    </>
  );
}

// One website

/** A project's grade and trend come from its website tests. A page test keeps its grade on its own row in the list. */
export const websiteGrades = siteGrades;
export function Project({ host }: { host: string }) {
  const { team } = useApp(), { data, error } = useData("projects.tests", { team, host }, 10_000), { data: list } = useData("projects.list", { team });
  const q = useSearchParams(), [asked] = useState(() => startOf(q)), [sheet, setSheet] = useState<"delete" | "preview" | "rename" | "access" | null>(asked ? "access" : null), router = useRouter(), start = useNewTest(), { testAgain, busy: opening, error: lost } = useTestAgain(), site = list?.find((s) => s.host === data?.host), { role } = useApp();
  const { items, error: failed } = useSiteMenu({ host: data?.host ?? host, pinned: data?.pinned ?? false, archived: data?.archived ?? false }, setSheet, false, data && data.project === null && !data.competitor ? () => setSheet("access") : undefined);
  const own = Boolean(data) && data!.project === null && !data!.competitor, { data: pass } = useData("passes.get", own ? { team, host: data!.host } : null), ends = endingSoon(pass);
  const graded = websiteGrades(data?.tests ?? []), newest = data?.competitor ? undefined : newestOther(data?.tests ?? []), report = newest ? { ...newest, subject: newest.subject! } : null;
  if (error) return <Empty fill icon="circle-exclamation" title="This project can’t be opened" text={error.message}><ButtonLink href="/app/projects">All projects</ButtonLink></Empty>;
  if (!data) return <div className="p-gutter"><Waiting text="Opening the project" /></div>;
  if (!data.tests.length) return <Empty fill icon="globe" title={`No tests of ${called(data)}`} text="Its tests were deleted, or it was never tested in this team.">{spends(role) && <Button kind="primary" onClick={() => start(data.host)}>New test</Button>}</Empty>;
  const running = data.tests.find((x) => ["queued", "running"].includes(x.status));
  const tags = (data.competitor || data.archived || data.pinned) && <>{data.competitor && <Tag text="Competitor" />}{data.pinned && <Tag text="Pinned" icon="star" />}{data.archived && <Tag text="Archived" />}</>;
  const actions = <>
    {spends(role) && <Button size="large" icon="arrows-rotate" disabled={opening} onClick={() => testAgain(data.tests)}>{opening ? "Opening…" : "Test again"}</Button>}
    {spends(role) && data.project === null && <Button size="large" icon="code-compare" onClick={() => setSheet("preview")}>Compare a preview</Button>}
    {items.length > 0 && <Menu trigger={<IconButton name="ellipsis" className="!h-10 !w-10" title={`More for ${called(data)}`} />} items={data.project !== null && spends(role) ? [{ title: "Rename…", icon: "pen-ruler", onClick: () => setSheet("rename") }, ...items] : items} />}
  </>;
  return (
    <>
      {sheet === "rename" && data.project !== null && <RenameProject host={data.host} name={data.project} onClose={() => setSheet(null)} />}
      {sheet === "access" && own && <SiteAccess host={data.host} start={asked ?? undefined} onClose={() => { setSheet(null); if (asked) router.replace(projectHref(data.host)); }} />}
      {sheet === "preview" && <PreviewSheet live={`https://${data.host}`} onClose={() => setSheet(null)} />}
      <div className="relative min-h-0 flex-1 scroll-pb-20 overflow-y-auto">
        <WebsiteTop host={data.host} about={data.about} graded={graded} move={data.move} report={report} elsewhere={Boolean(data.tests[0]?.subject)} running={running} tags={tags} actions={actions} />
        <div className={cx("mx-auto flex w-full flex-col gap-8 pb-28 pt-7", PADDED_FRAME)}>
          {(failed || lost) && <Notice text={(failed || lost)!} />}
          {ends && <div className="flex flex-col items-start gap-2"><Notice tone="amber" text={ends} />{manages(role) && <Button onClick={() => setSheet("access")}>Set up new access</Button>}</div>}
          {report && <ReportCard host={data.host} report={report} />}
          {!data.competitor && <OpenProblems host={data.host} quiet={report !== null || Boolean(data.tests[0]?.subject)} />}
          <SiteTests tests={data.tests} more={data.more} note={site?.nextAt ? <>The next scheduled test is on {day(site.nextAt)}. <Link href="/app/schedules" className={inlineLink}>Schedules</Link></> : undefined} />
          {data.project === null && <><Audiences host={data.host} audiences={data.audiences} />
          <ProjectPanel team={team} host={data.host} /></>}
          <AgreementCard team={team} />
        </div>
      </div>
      {sheet === "delete" && <DeleteConfirm hosts={[data.host]} tests={data.tests.length} onClose={() => setSheet(null)} onDone={() => router.push("/app/projects")} />}
    </>
  );
}
const TOP = 3;
/** The three problems of this website to fix first, each with its fix and buttons, and the way to all of them. */
function OpenProblems({ host, quiet }: { host: string; /** The newest test isn't of the website, so without a problem there is nothing to say here. */ quiet: boolean }) {
  const { team } = useApp(), { data, error: lost } = useData("problems.list", { team }), { mark, told } = useMarked(), open = data?.filter((p) => p.state === "open" && bare(p.host) === bare(host)).sort(worstFirst);
  if (quiet && !open?.length) return told;
  return (
    <div>
      {told}
      <Card title={open?.length ? (quiet ? (isNamed(host) ? "Open problems" : "Open problems on the website") : "Fix these first") : "Open problems"} action={open && open.length > TOP ? <Link href={`/app/problems?site=${encodeURIComponent(host)}`} className={cx(textLink, "text-meta font-medium")}>All {open.length} open problems</Link> : undefined}>
        {!open ? <Pad>{lost ? <Notice text={lost.message} /> : <Waiting text="Loading problems" />}</Pad> : !open.length ? <Row title="Nothing to fix right now" note="What the next full test finds is listed here, the worst first." /> : <ul className="divide-y divide-line">{open.slice(0, TOP).map((p, n) => <ProblemItem key={p.key} p={p} first={n === 0} here onFixed={(x) => mark(x, true)} />)}</ul>}
      </Card>
    </div>
  );
}
type Audience = Answer<"projects.tests">["audiences"][number];
/** The groups of visitors this site is tested with. "Test all audiences" opens New test with all of them ticked. */
function Audiences({ host, audiences }: { host: string; audiences: Audience[] }) {
  const { team, role } = useApp(), router = useRouter(), { sets } = useSets(), [adding, setAdding] = useState(false), [pick, setPick] = useState(""), { busy, error, act } = useAct(), can = spends(role);
  const save = (list: { set: string; name: string }[]) => act(async () => { await call("projects.setAudiences", { team, host, audiences: list }); refresh("projects.tests"); });
  const left = sets.filter((x) => !audiences.some((a) => a.set === x.id)), full = audiences.length >= MOST_AUDIENCES;
  const add = () => { setPick(left[0]!.id); setAdding(true); };
  const testAll = () => {
    const ids = audiences.map((a) => a.set).filter((id) => sets.some((x) => x.id === id));
    draft.now = { ...blank(), ...startIn(host), set: ids[0] ?? blank().set, sets: ids.length > 1 ? ids : [] };
    router.push("/app/new");
  };
  return (
    <Card title="Audiences" note={audiences.length ? "Each audience is tested by its own group of visitors." : undefined}
      action={can && audiences.length ? <span className="flex gap-2">{!full && left.length > 0 && <Button icon="plus" onClick={add}>Add</Button>}{audiences.length > 1 && <Button onClick={testAll}>Test all audiences</Button>}</span> : undefined}>
      {!audiences.length && <Row title="Test the website with two groups of people or more, and compare how each one sees it.">{can && left.length > 0 && <Button icon="plus" onClick={add}>Add an audience</Button>}</Row>}
      {audiences.map((a, n) => (
        <Row key={a.set} title={<span className="flex items-center gap-2"><span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: colorOf(n) }} />{a.name}</span>} note={a.gradeAt ? `Last graded ${day(a.gradeAt)}` : "Not tested yet"}>
          <span className="flex items-center gap-3">
            {a.trend.length > 1 && <Trend scores={a.trend} />}
            {a.grade !== null ? (a.run ? <Link href={`/app/tests/${a.run}`} aria-label={`${a.name}’s latest report`}><Grade letter={letter(a.grade)} size={26} /></Link> : <Grade letter={letter(a.grade)} size={26} />) : <span className="text-fg-3">—</span>}
            {can && <IconButton name="xmark" title={`Remove ${a.name}`} disabled={busy} onClick={() => void save(audiences.filter((x) => x.set !== a.set).map(({ set, name }) => ({ set, name })))} />}
          </span>
        </Row>
      ))}
      {error && <Notice text={error} />}
      {adding && <Sheet open title="Add an audience" onClose={() => setAdding(false)} onSubmit={() => void save([...audiences.map(({ set, name }) => ({ set, name })), { set: pick, name: sets.find((x) => x.id === pick)?.name ?? "Visitors" }]).then((ok) => { if (ok) setAdding(false); })}
        footer={<><Button onClick={() => setAdding(false)}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || !pick}>{busy ? "Adding…" : "Add"}</Button></>}>
        <Row title="Visitors from"><Select label="Visitors from" value={pick} options={left.map((x) => x.id)} title={(id) => sets.find((x) => x.id === id)?.name ?? ""} onChange={setPick} /></Row>
      </Sheet>}
    </Card>
  );
}
