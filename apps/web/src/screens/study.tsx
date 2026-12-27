"use client";
// The combined report of an audience test: every audience's test merged, with the audience bar to move to each one's own report.
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { reachOf, type Weight } from "@climbos/cloud/audiences";
import { REGRADED, changes, compare, completed, everyVisit, groupKinds, letter, title, whole, type GroupKind, type Run, type Setup, type Visit } from "@climbos/engine";
import { calm } from "@/lib/calm";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { download as fetchFile } from "@/lib/download";
import { plural, when } from "@/lib/format";
import { colorOf, differences, everyone, findingsOf, gradeOf, insteadOfGrade, lead, leaving, leftWords, manyOf, matrix, mergedRun, missingOf, noGradeSaid, onlyOne, overallOf, type MergedFinding, type Part } from "@/lib/study";
import { ChatJob, queueChat, useLocalMcp } from "./chat-app";
import { StudySummary } from "./study-summary";
import { UsefulVote } from "./useful-vote";
import { Button, Copy, cx, Empty, Field, Grade, Icon, Menu, Meter, Notice, PageHeader, Scroll, Select, Sheet, Switch, Tabs, Tag, Waiting, inlineLink } from "@/ui/kit";
import { blank, draft, spends, useApp, type Draft } from "./app";
import { againOf } from "./new-test-types";
import { KindWords, reportTabs, RunHost, typeLook, wordsOf, type Tab as ReportTab } from "@/lib/test-types";
import { severity } from "./problems";
import { ButtonLinkText, Chart, Groups, Point, Section, Technical, type Entry, type Go } from "./report";
import { VisitorsTab } from "./visitors-extra";
import { stageOf } from "./live";
import { StepPicture } from "./test";
import { CommentButton, CommentsPanel, CommentsProvider, CommentsToggle, type Anchor } from "./comments";
import { Badge } from "./visitors";
import { called, filedAs, headed } from "@/lib/called";

type Study = Answer<"studies.get">;
type Tab = ReportTab;
const LIVE = ["queued", "running", "paused"], WIDTH = "max-w-[1080px]";
const WEIGHTS: Weight[] = ["equal", "visitors"];
const weightName = (w: Weight, many: string) => (w === "equal" ? "Each audience counts the same" : `By number of ${many}`);
const STATUS: Record<string, string> = { queued: "Waiting to start", running: "Running", paused: "Paused. Open it to continue.", finished: "Finished", failed: "Didn’t finish", interrupted: "Stopped" };

/** "Test again" on an audience study: the same audiences, and for a page, the same page for the brand's website. */
export function studyAgain(study: { host: string; audiences: { set: string }[] }, parts: { set: string; setup: Setup; uuid?: string }[]): Draft {
  const s = parts[0]!.setup;
  return { ...blank(), ...againOf(s, study.host, parts[0]!.uuid), ...(s.subject && parts[0]!.uuid ? { again: parts[0]!.uuid } : {}), mode: s.mode, task: s.task, devices: s.devices, set: study.audiences[0]!.set, sets: study.audiences.map((a) => a.set), count: s.personas.length, signedIn: s.signedIn, ownLanguage: s.ownLanguage === true, goalPage: s.goal?.page ?? "", goalText: s.goal?.text ?? "",
    counts: Object.fromEntries(parts.map((p) => [p.set, p.setup.personas.length])) };
}

const assemble = (d: Answer<"runs.get">): Run => { const r = JSON.parse(d.body) as Run; return { ...r, visits: everyVisit(r.setup, d.visits.map((v) => JSON.parse(v.body) as Visit)) }; };
/** Finished reports, each fetched once. */
function useRuns(team: string, uuids: string[]) {
  const [runs, setRuns] = useState(new Map<string, Run>()), [failed, setFailed] = useState<string | null>(null), asked = useRef(new Set<string>()), here = useRef(team), key = uuids.join();
  useEffect(() => {
    // The list grows as audiences finish. An answer already on its way still counts then: it is asked for once.
    if (here.current !== team) { here.current = team; asked.current.clear(); setRuns(new Map()); setFailed(null); }
    for (const uuid of uuids) if (!asked.current.has(uuid)) {
      asked.current.add(uuid);
      call("runs.get", { team: team as never, uuid }).then((d) => { if (here.current === team) setRuns((m) => new Map(m).set(uuid, assemble(d))); }, (e: Error) => { if (here.current === team) { asked.current.delete(uuid); setFailed(e.message); } });
    }
  }, [team, key]); // eslint-disable-line react-hooks/exhaustive-deps -- `key` stands for the list
  return { runs, failed };
}

/** All audiences, then each audience's own report. Shown on the combined report and on every audience's report. */
export function AudienceBar({ study, current }: { study: string; current: string | null }) {
  const { team } = useApp(), { data } = useData("studies.get", { team, uuid: study });
  const chip = (on: boolean) => cx("flex h-7 shrink-0 items-center gap-1.5 rounded-control px-2.5 text-ui", on ? "bg-press font-medium text-fg" : "text-fg-2 hover:bg-hover hover:text-fg");
  return (
    <nav aria-label="Audiences" className="shrink-0 border-b border-line-2 px-gutter">
      <div className={cx("mx-auto flex min-h-11 items-center gap-1 overflow-x-auto py-2", WIDTH)}>
        <Link href={`/app/studies/${study}`} aria-current={current === null ? "page" : undefined} className={chip(current === null)}><Icon name="users" size={12} />All audiences</Link>
        {data?.audiences.map((a, n) => a.test
          ? <Link key={a.run} href={`/app/tests/${a.run}`} aria-current={current === a.run ? "page" : undefined} className={chip(current === a.run)}><span aria-hidden className="size-2 rounded-full" style={{ background: colorOf(n) }} />{a.name}</Link>
          : <span key={a.run} className={cx(chip(false), "cursor-default text-fg-2 hover:bg-transparent")}><span aria-hidden className="size-2 rounded-full opacity-50" style={{ background: colorOf(n) }} />{a.name} (deleted)</span>)}
      </div>
    </nav>
  );
}

export function StudyReport({ id }: { id: string }) {
  const { team } = useApp(), [live, setLive] = useState(true), { data: study, error } = useData("studies.get", { team, uuid: id }, live ? 4000 : undefined);
  const running = Boolean(study?.audiences.some((a) => a.test && LIVE.includes(a.test.status)));
  useEffect(() => { if (study) setLive(running); }, [study, running]);
  if (error) return <Empty fill icon="circle-exclamation" title={error.code === "not_found" ? "This audience test isn’t here" : "The report can’t be opened"} text={error.code === "not_found" ? "It was deleted, or it belongs to another team." : error.message}><Button onClick={() => history.back()}>Go back</Button></Empty>;
  if (!study) return <div className="p-gutter"><Waiting text="Opening the audience test" /></div>;
  return <Combined study={study} running={running} />;
}

function Combined({ study, running }: { study: Study; running: boolean }) {
  const { team, role } = useApp(), router = useRouter(), q = useSearchParams(), { busy, error, setError, act } = useAct(), [shares, setShares] = useState(false), [exporting, setExporting] = useState(false);
  const finished = study.audiences.filter((a) => a.test?.status === "finished"), { runs, failed } = useRuns(team, finished.map((a) => a.run));
  const parts: Part[] = useMemo(() => finished.flatMap((a) => { const run = runs.get(a.run); return run ? [{ name: a.name, set: a.set, uuid: a.run, run }] : []; }), [finished, runs]);
  const colors = useMemo(() => new Map(study.audiences.map((a, n) => [a.run, colorOf(n)])), [study.audiences]), color = (p: Part) => colors.get(p.uuid)!;
  const [chosen, setChosen] = useState<Weight | null>(null), weight = chosen ?? study.weight;
  const over = !running, loading = parts.length < finished.length, gone = missingOf(parts), done = over && !loading && study.audiences.every((a) => !a.test || a.test.status === "finished");
  const matching = useMatching(study, over && !loading && parts.length > 1);
  const setup = parts[0]?.run.setup, subject = setup?.subject ?? asSubject(study.subject), tabs = reportTabs({ subject }), words = wordsOf({ subject });
  const asked = q.get("tab") as Tab, tab = tabs.some((t) => t.id === asked) ? asked : "overview";
  const go: Go = (t, visitor, step) => { const p = new URLSearchParams(t === "overview" ? {} : { tab: t }); if (visitor) { p.set("visitor", visitor); p.set("step", String(step ?? 0)); } history.replaceState(null, "", `${location.pathname}${p.size ? `?${p}` : ""}`); };
  const weigh = (w: Weight) => { setChosen(w); if (spends(role)) void call("studies.setWeight", { team, uuid: study.uuid, weight: w }).then(() => { setError(null); refresh("studies.get", "projects.list"); }, (e: Error) => { setChosen(null); setError(`The weighting wasn’t saved. ${e.message}`); }); };
  const testAgain = () => {
    if (!parts.length) return;
    draft.now = studyAgain(study, parts.map((p) => ({ set: p.set, setup: p.run.setup, uuid: p.uuid })));
    router.push("/app/new");
  };
  const download = (format: "pdf" | "html") => act(async () => {
    setExporting(true);
    try { await fetchFile(`/api/export/${study.uuid}?study=1&team=${team}&format=${format}&zone=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`, `${filedAs(study, subject)} audiences.${format}`); } finally { setExporting(false); }
  });
  const body = !parts.length ? null : tab === "overview" ? <Overview parts={parts} color={color} weight={weight} weigh={weigh} merged={findingsOf(parts, weight, matching.groups)} />
    : tab === "findings" ? <Findings parts={parts} color={color} weight={weight} merged={findingsOf(parts, weight, matching.groups)} matching={matching} go={go} />
    : tab === "groups" ? <Groups key="audience" run={mergedRun(parts, weight, matching.groups)} kinds={["audience", ...groupKinds] as GroupKind[]} named={parts.map((p) => p.name)} />
    : tab === "technical" ? <><p className="mb-4 text-fg-2">Checked once, from {parts[0]!.name}’s test: {subject ? `the ${typeLook(subject.type).title.toLowerCase()}’s own checks don’t depend on who reads it.` : "the site’s own checks don’t depend on who visits."}</p><Technical run={parts[0]!.run} place="cloud" file={done ? { id: study.uuid, study: true } : undefined} /></>
    : tab === "compare" ? <Compare study={study} parts={parts} color={color} /> : null;
  // Comments on the combined report sit with its first remaining test, apart from that test's own threads.
  const home = study.audiences.find((a) => a.test)?.run;
  const label = useCallback((a: Anchor) => a.kind === "finding" ? parts.flatMap((p) => p.run.analysis?.findings ?? []).find((f) => (f.problem ?? f.id) === a.key || f.id === a.key)?.title ?? "A problem" : a.kind === "text" ? "A highlight" : "The combined report", [parts]);
  const jump = useCallback((a: Anchor) => { if (a.kind === "finding") { go("findings"); setTimeout(() => document.getElementById(`m-${a.key}`)?.scrollIntoView({ block: "start", behavior: calm() ? "auto" : "smooth" }), 120); } }, []); // eslint-disable-line react-hooks/exhaustive-deps -- `go` only writes the address
  const page = (
    <>
      <PageHeader width={WIDTH} title={subject ? headed(subject) : called(study)} subtitle={`${subject ? `${typeLook(subject.type).title} for ${called(study)} · ` : ""}${plural(study.audiences.length, "audience")} · ${when(study.createdAt)}`} tabs={<Tabs tabs={tabs} value={tab} onChange={(t) => go(t)} />}>
        {home && <CommentsToggle />}
        {done && <Button icon="globe" onClick={() => setShares(true)}>Share</Button>}
        {done && <Menu trigger={<Button icon="arrow-up-from-bracket" disabled={busy}>Export</Button>} items={[{ title: "PDF", onClick: () => void download("pdf") }, { title: "Web page", onClick: () => void download("html") }]} />}
        {spends(role) && over && parts.length > 0 && <Button icon="arrows-rotate" onClick={testAgain}>Test again</Button>}
      </PageHeader>
      <AudienceBar study={study.uuid} current={null} />
      {(exporting || error || failed) && <div className="shrink-0 px-gutter pt-4"><div className={cx("mx-auto", WIDTH)}>{exporting ? <Waiting text="Preparing the file" /> : <Notice text={(error ?? failed)!} />}</div></div>}
      <div className="flex min-h-0 flex-1"><div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {tab === "visitors" && parts.length ? <Visitors parts={parts} color={color} go={go} visitor={q.get("visitor")} step={Number(q.get("step")) || 0} /> : (
        <Scroll key={tab} width={WIDTH}><div data-selectable>
          <div className="flex flex-col gap-8">
            {(running || study.audiences.some((a) => a.test && a.test.status !== "finished")) && <Progress study={study} />}
            {loading && <Waiting text={`Opening the reports of ${plural(finished.length, "audience")}`} />}
            {!loading && !parts.length && !running && <Empty icon="circle-exclamation" title="No audience finished" text="Open an audience above to see why its test stopped." />}
            {!loading && !parts.length && running && <p className="text-fg-2">The combined report fills in as each audience finishes. You can close this page.</p>}
            {body}
            {parts.length > 0 && <p className="text-meta text-fg-2">{gone && `${gone} `}{words.Many} are simulated. They are good for finding problems, not for predicting sales or sign-ups, and differences between audiences can come from the AI model’s assumptions about people.</p>}
          </div>
        </div></Scroll>
      )}
      </div>{home && <CommentsPanel />}</div>
      {shares && <ShareStudy uuid={study.uuid} onClose={() => setShares(false)} />}
    </>
  );
  return <RunHost.Provider value={study.host}><KindWords.Provider value={words}>{home ? <CommentsProvider uuid={home} study={study.uuid} label={label} jump={jump}>{page}</CommentsProvider> : page}</KindWords.Provider></RunHost.Provider>;
}

/**
 * Runs the one matching pass when every audience is done and nobody has yet. Viewers can't spend, so they see findings joined by key only.
 * After a failure it runs again only when a member presses "Try again": a failed pass that was paid for is never repeated by itself.
 */
function useMatching(study: Study, ready: boolean) {
  const { team, role } = useApp(), [state, setState] = useState<"idle" | "going" | "failed">("idle"), [error, setError] = useState<string | null>(null), started = useRef(false);
  // Audiences a chat app played are matched by the same chat app, if it's on here. Elsewhere nobody pays for it: the page waits.
  const mcp = useLocalMcp(), chat = study.audiences.find((a) => a.test?.chat)?.test?.chat ?? null, [job, setJob] = useState<string | null>(null);
  const run = useCallback((again: boolean) => {
    setState("going"); setError(null);
    if (chat) { if (!mcp?.canStart) { setState("idle"); return; } void queueChat(team, chat, { kind: "match", study: study.uuid }).then(setJob, (e: Error) => { setState("failed"); setError(e.message); }); return; }
    call("studies.match", { team, uuid: study.uuid, ...(again ? { again: true } : {}) }).then((groups) => { setState(groups ? "idle" : "going"); refresh("studies.get"); if (!groups) setTimeout(() => refresh("studies.get"), 20_000); }, (e: Error) => { setState("failed"); setError(e.message); refresh("studies.get"); });
  }, [team, study.uuid, chat, mcp?.canStart]);
  useEffect(() => {
    if (!ready || study.matching || !spends(role) || started.current || (chat && !mcp)) return;
    started.current = true; run(false);
  }, [ready, study.matching, role, run]);
  const failed = state === "failed" || (state === "idle" && study.matchingFailed);
  return {
    job: job && chat ? <ChatJob uuid={job} done={(j) => { setJob(null); setState(j.status === "done" ? "idle" : "failed"); if (j.status !== "done") setError(j.status === "cancelled" ? "Cancelled." : j.error ?? "The chat app couldn’t match the findings."); refresh("studies.get"); }} /> : null,
    groups: study.matching, going: state === "going" && (!study.matching || study.matchingFailed),
    error: failed ? (error ?? "Claude’s answer couldn’t be used.") : null, retry: failed && ready && spends(role) ? () => run(true) : null,
  };
}

/** What the test is of, from the list, before the first report is there to say it. */
const asSubject = (s: Study["subject"]) => (s ? ({ type: s.type, title: s.title, files: [], fields: s.form ? { form: s.form } : {} } as unknown as NonNullable<Setup["subject"]>) : undefined);
function Progress({ study }: { study: Study }) {
  const setup = { subject: asSubject(study.subject) }, who = wordsOf(setup);
  return (
    <section aria-label="Progress of each audience" className="flex flex-col gap-2.5 rounded-card border border-line-2 p-4">
      <h2 className="text-section-title">Audiences</h2>
      {study.audiences.map((a, n) => (
        <div key={a.run} className="grid items-center gap-x-3 gap-y-1 sm:grid-cols-[minmax(0,200px)_minmax(0,1fr)_auto]">
          <span className="flex min-w-0 items-center gap-2"><span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: colorOf(n) }} /><span className="truncate font-medium">{a.name}</span></span>
          {a.test ? <span className="flex min-w-0 items-center gap-3"><Meter className="flex-1" value={a.test.status === "finished" ? a.test.visitors : a.test.done} total={a.test.visitors} label={`Progress of ${a.name}`} /><span className="shrink-0 text-meta tabular-nums text-fg-2">{a.test.status === "running" ? (a.test.done ? `${a.test.done} of ${plural(a.test.visitors, who.one, who.many)} done` : (stageOf(setup, a.test.stage) ?? "Getting ready")) : STATUS[a.test.status]}</span></span> : <span className="text-fg-2">Deleted</span>}
          {a.test && <Link href={`/app/tests/${a.run}`} className="text-meta text-sage hover:underline">{LIVE.includes(a.test.status) ? "Watch" : "Open"}</Link>}
        </div>
      ))}
    </section>
  );
}

const reachText = (parts: Part[], m: MergedFinding) => parts.map((p, n) => `${p.name} ${m.reach[n]!.hit}/${m.reach[n]!.of}`).join(" · ");
function Reach({ parts, m, color }: { parts: Part[]; m: MergedFinding; color: (p: Part) => string }) {
  return <span className="flex flex-wrap gap-x-3 gap-y-0.5 text-meta tabular-nums text-fg-2" aria-label={reachText(parts, m)}>{parts.map((p, n) => <span key={p.uuid} className={cx("flex items-center gap-1.5", !m.reach[n]!.hit && "text-fg-2")}><span aria-hidden className="size-2 rounded-full" style={{ background: color(p), opacity: m.reach[n]!.hit ? 1 : 0.35 }} />{p.name} {m.reach[n]!.hit}/{m.reach[n]!.of}</span>)}</span>;
}

function Overview({ parts, color, weight, weigh, merged }: { parts: Part[]; color: (p: Part) => string; weight: Weight; weigh: (w: Weight) => void; merged: MergedFinding[] }) {
  const overall = overallOf(parts, weight), gaps = differences(parts), agree = parts.length > 1 ? merged.filter(everyone) : [], rows = matrix(parts), leave = leaving(parts), counted = insteadOfGrade(parts);
  return (
    <div className="flex flex-col gap-8">
      <section className="grid gap-6 rounded-card border border-line-2 p-5 md:grid-cols-[270px_minmax(0,1fr)]">
        <div className="flex flex-col gap-3">
          <p className="text-meta text-fg-2">{counted ? counted.title : "Combined grade"}</p>
          {counted ? <><p className="text-figure tabular-nums">{counted.n} of {counted.of}</p><p className="text-meta text-fg-2">{counted.why}</p></> : overall === null ? <p className="text-fg-2">{noGradeSaid(parts)}</p> : <div className="flex items-center gap-3"><Grade letter={letter(overall)} size={44} /><span className="text-figure tabular-nums">{whole(overall)}</span></div>}
          <Select label="Weighting" className="w-full" value={weight} options={WEIGHTS} title={(w) => weightName(w, manyOf(parts))} onChange={weigh} />
        </div>
        <ul className="flex flex-col justify-center gap-3" aria-label={counted ? "Each audience by itself" : "Each audience’s grade"}>
          {parts.map((p, n) => { const g = gradeOf(p), c = counted?.each[n]; return (
            <li key={p.uuid} className="grid grid-cols-[minmax(0,150px)_minmax(0,1fr)_64px] items-center gap-3">
              <Link href={`/app/tests/${p.uuid}`} className="flex min-w-0 items-center gap-2 hover:underline"><span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: color(p) }} /><span className="truncate">{p.name}</span></Link>
              <span className="h-2 overflow-hidden rounded-full bg-press"><span className="block h-full rounded-full" style={{ width: `${c ? (c.n / Math.max(1, c.of)) * 100 : g ?? 0}%`, background: color(p) }} /></span>
              <span className="text-right tabular-nums">{c ? `${c.n} of ${c.of}` : g === null ? <span className="text-fg-2">No grade</span> : <>{whole(g)} <span className="text-fg-2">{letter(g)}</span></>}</span>
            </li>
          ); })}
        </ul>
      </section>

      <StudySummary parts={parts} merged={merged} overall={overall} />
      <Section heading="Where audiences agree" note="Problems every audience ran into.">
        {agree.length ? <ul className="flex flex-col gap-3">{agree.slice(0, 6).map((m) => <li key={m.key} className="flex flex-col gap-1"><span className="font-semibold">{lead(m).finding.title}</span><Reach parts={parts} m={m} color={color} /></li>)}</ul> : <p className="text-fg-2">No problem reached every audience.</p>}
      </Section>

      <Section heading="Where they differ" note={`Shown when both audiences have at least 5 ${manyOf(parts)} who finished and the gap is more than 5 points out of 100.`}>
        {gaps.length ? <ul className="flex flex-col gap-2.5">{gaps.map((d) => <li key={`${d.measure.id}-${d.a}-${d.b}`} className="flex flex-wrap items-start justify-between gap-2"><span className="min-w-0 flex-1 basis-80">{d.text}</span><Tag text={d.gap.likely ? "Likely real" : "Could be chance"} tone={d.gap.likely ? "green" : "gray"} /></li>)}</ul> : <p className="text-fg-2">No gaps big enough to show.</p>}
      </Section>

      <Section heading="Audiences side by side" note="Darker cells did better. Ratings are out of 5.">
        <div tabIndex={0} role="group" aria-label="Table" className="overflow-x-auto rounded-card border border-line-2 p-4">
          <table className="w-full tabular-nums">
            <thead><tr><th className="border-b border-line-2 pb-2 text-left text-meta font-medium text-fg-2">Measure</th>{parts.map((p) => <th key={p.uuid} className="border-b border-line-2 pb-2 pl-3 text-left text-meta font-medium text-fg-2"><span className="flex items-center gap-1.5"><span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: color(p) }} />{p.name}</span></th>)}</tr></thead>
            <tbody>{rows.map((r) => <tr key={r.measure.id}><td className="py-1.5 pr-3">{r.measure.title}</td>{r.cells.map((c, n) => <td key={parts[n]!.uuid} className="py-1 pl-3"><span className="block rounded-chip px-2 py-1" style={{ background: c.good === null ? undefined : `color-mix(in srgb, var(--leaf) ${Math.round(c.good * 55)}%, transparent)` }}>{c.text}</span></td>)}</tr>)}</tbody>
          </table>
        </div>
      </Section>

      {leave.length > 0 && <Section {...leftWords(parts)}>
        <div tabIndex={0} role="group" aria-label="Table" className="overflow-x-auto rounded-card border border-line-2 p-4">
          <table className="w-full tabular-nums">
            <thead><tr><th className="border-b border-line-2 pb-2 text-left text-meta font-medium text-fg-2">Reason</th>{parts.map((p) => <th key={p.uuid} className="border-b border-line-2 pb-2 pl-3 text-right text-meta font-medium text-fg-2"><span className="inline-flex items-center gap-1.5"><span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: color(p) }} />{p.name}</span></th>)}</tr></thead>
            <tbody>{leave.map((r) => <tr key={r.reason} className="[&>td]:pt-2"><td>{r.title}</td>{r.counts.map((c, n) => <td key={parts[n]!.uuid} className={cx("pl-3 text-right", !c && "text-fg-2")}>{c} of {completed(parts[n]!.run).length}</td>)}</tr>)}</tbody>
          </table>
        </div>
      </Section>}
    </div>
  );
}

type Filter = "all" | "shared" | "one" | `set:${string}`;
function Findings({ parts, color, weight, merged, matching, go }: { parts: Part[]; color: (p: Part) => string; weight: Weight; merged: MergedFinding[]; matching: ReturnType<typeof useMatching>; go: Go }) {
  const [filter, setFilter] = useState<Filter>("all"), options: Filter[] = ["all", ...(parts.length > 1 ? ["shared", "one"] as const : []), ...parts.map((p) => `set:${p.set}` as const)];
  const name = (f: Filter) => (f === "all" ? "Everything" : f === "shared" ? "Shared by all audiences" : f === "one" ? "Only one audience" : `Reached ${parts.find((p) => `set:${p.set}` === f)?.name ?? ""}`);
  const shown = merged.filter((m) => filter === "all" || (filter === "shared" ? everyone(m) : filter === "one" ? onlyOne(m) : m.reach[parts.findIndex((p) => `set:${p.set}` === filter)]!.hit > 0));
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-fg-2">{merged.length ? `${plural(merged.length, "problem")}, the widest first. ${weight === "equal" ? "Each audience counts the same." : `Counted by number of ${manyOf(parts)}.`}` : "No problems stood out."}</p>
        <Select label="Show" value={filter} options={options} title={name} onChange={setFilter} />
      </div>
      {matching.job ?? (matching.going && <Waiting text="Matching findings across audiences" />)}
      {matching.error && <Notice text={`Findings couldn’t be matched across audiences: ${matching.error}`}>{matching.retry && <Button size="small" onClick={matching.retry}>Try again</Button>}</Notice>}
      {shown.map((m) => <MergedCard key={m.key} parts={parts} m={m} color={color} weight={weight} go={go} />)}
      {merged.length > 0 && !shown.length && <p className="text-fg-2">Nothing matches this filter.</p>}
    </div>
  );
}
function MergedCard({ parts, m, color, weight, go }: { parts: Part[]; m: MergedFinding; color: (p: Part) => string; weight: Weight; go: Go }) {
  const top = lead(m), f = top.finding, part = parts[top.audience]!, look = severity[m.severity as keyof typeof severity];
  const evidence = m.members.flatMap((x) => x.finding.evidence.slice(0, 2).flatMap((e) => { const p = parts[x.audience]!, visit = p.run.visits.find((v) => v.id === e.visitor), step = visit?.steps[e.step]; return visit && step ? [{ p, n: x.audience, visit, step, words: e.words ?? step.act.comment }] : []; })).slice(0, 4), first = evidence[0];
  return (
    <article id={`m-${m.key}`} className="flex flex-wrap items-start gap-4.5 rounded-card border border-line-2 p-4">
      <div className="flex min-w-0 flex-1 basis-80 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2"><Tag text={title("severity", m.severity)} icon={look.icon} tone={look.tone} /><span className="text-meta text-fg-2">{title("finding", f.area)} · {Math.round(reachOf(m.reach, weight) * 100)}% reached</span><span className="ml-auto flex items-center gap-1"><UsefulVote uuid={part.uuid} finding={f.id} /><CommentButton anchor={{ kind: "finding", key: m.key }} /></span></div>
        <h2 className="text-title">{f.title}</h2>
        <Reach parts={parts} m={m} color={color} />
        <p className="text-fg-2">{f.detail}</p>
        <div className="py-0.5"><p className="font-semibold">Fix ({f.effort} effort)</p><p>{f.recommendation}</p></div>
        {evidence.map((e, n) => <button key={n} type="button" onClick={() => go("visitors", `${e.n + 1}-${e.visit.id}`, e.step.index)} className="flex items-start gap-2 rounded-chip text-left hover:bg-hover"><Badge person={e.visit.persona} size={24} /><span>{e.words} <span className="text-fg-2">{e.visit.persona.name}, {e.p.name}</span></span></button>)}
        {m.members.length > 1 && <p className="text-meta text-fg-2">Found in {plural(new Set(m.members.map((x) => x.audience)).size, "report")}. <Link href={`/app/tests/${part.uuid}?tab=findings`} className={inlineLink}>Open {part.name}’s report</Link></p>}
      </div>
      {first && <button type="button" aria-label="See this step" onClick={() => go("visitors", `${first.n + 1}-${first.visit.id}`, first.step.index)} className={first.visit.device === "phone" ? "w-28" : "w-60"}><StepPicture run={first.p.uuid} visit={first.visit} step={first.step} className="rounded-control border border-line-2" /></button>}
    </article>
  );
}

function Visitors({ parts, color, go, visitor, step }: { parts: Part[]; color: (p: Part) => string; go: Go; visitor: string | null; step: number }) {
  const [only, setOnly] = useState<string | null>(null);
  const entries = useMemo<Entry[]>(() => parts.flatMap((p, n) => (only && only !== p.uuid ? [] : p.run.visits.map((v) => ({ key: `${n + 1}-${v.id}`, uuid: p.uuid, visit: v, audience: { name: p.name, color: color(p) }, run: p.run })))), [parts, only, color]);
  const chip = (on: boolean) => cx("flex h-7 shrink-0 items-center gap-1.5 rounded-control border px-2.5", on ? "border-leaf bg-lime-soft/50 font-medium" : "border-line-2 hover:bg-hover");
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div role="radiogroup" aria-label={`Show ${manyOf(parts)} from`} className="flex shrink-0 gap-1.5 overflow-x-auto border-b border-line-2 px-gutter py-2">
        <button type="button" role="radio" aria-checked={only === null} onClick={() => setOnly(null)} className={chip(only === null)}>All audiences</button>
        {parts.map((p) => <button key={p.uuid} type="button" role="radio" aria-checked={only === p.uuid} onClick={() => setOnly(p.uuid)} className={chip(only === p.uuid)}><span aria-hidden className="size-2 rounded-full" style={{ background: color(p) }} />{p.name}</button>)}
      </div>
      <VisitorsTab entries={entries} visitor={visitor} step={step} go={go} />
    </div>
  );
}

/** Each audience against its own audience in the last audience test of the site. */
function Compare({ study, parts, color }: { study: Study; parts: Part[]; color: (p: Part) => string }) {
  const { team } = useApp(), { data: all, error } = useData("studies.ofHost", { team, host: study.host });
  const before = all?.find((s) => s.createdAt < study.createdAt && s.audiences.some((a) => a.test?.status === "finished"));
  const pairs = useMemo(() => parts.map((p) => ({ p, old: before?.audiences.find((a) => a.set === p.set && a.test?.status === "finished") ?? null })), [parts, before]);
  const { runs, failed } = useRuns(team, pairs.flatMap((x) => (x.old ? [x.old.run] : [])));
  if (error ?? failed) return <Notice text={(error?.message ?? failed)!} />;
  if (!all) return <Waiting text="Finding the last audience test" />;
  if (!before || !pairs.some((x) => x.old)) return <Empty icon="arrow-right-arrow-left" title="Nothing to compare yet" text="Test these audiences again to see what changed for each of them." />;
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col items-start gap-1.5"><h2 className="text-title">Since {when(before.createdAt)}</h2><p className="text-fg-2">Each audience is compared with itself in the last audience test. AI models don’t behave identically twice, so small changes are within normal variation.</p><Link href={`/app/studies/${before.uuid}`} className="text-sage hover:underline">Open the earlier audience test</Link></div>
      {pairs.map(({ p, old }) => {
        const prev = old ? runs.get(old.run) : undefined, c = prev ? compare(p.run, prev) : null;
        return (
          <section key={p.uuid} className="flex flex-col gap-2">
            <h3 className="flex items-center gap-2 text-section-title"><span aria-hidden className="size-2.5 rounded-full" style={{ background: color(p) }} />{p.name}</h3>
            {!old ? <p className="text-fg-2">Not in the earlier audience test.</p> : !prev ? <Waiting text={`Opening ${p.name}’s earlier report`} /> : !c ? <p className="text-fg-2">One of the two has no grade, so there is nothing to compare.</p> : <>
              {c.differences.length > 0 && <p className="text-meta text-fg-2">Not like for like: this test had {new Intl.ListFormat("en").format(c.differences)}.</p>}
              {c.regraded && <p className="text-meta text-fg-2">{REGRADED}</p>}
              <div className="rounded-card border border-line-2 p-4"><Chart html={`<div class=rf>${changes(p.run, prev)}</div>`} /></div>
              {c.gone.length > 0 && <ul className="flex flex-col gap-1.5">{c.gone.map((t) => <Point key={t} icon="circle-check" color="text-sage">Not seen this time: {t}</Point>)}</ul>}
            </>}
          </section>
        );
      })}
    </div>
  );
}

function ShareStudy({ uuid, onClose }: { uuid: string; onClose: () => void }) {
  const { team } = useApp(), { data, error: lost } = useData("shares.ofStudy", { team, uuid }), { data: t } = useData("teams.get", { team }), { busy, error, act } = useAct();
  const link = data ? (data.host ? `https://${data.host}/${data.share}` : `${location.origin}/r/${data.share}`) : null;
  return (
    <Sheet open title="Share the combined report" onClose={onClose} footer={<Button kind="primary" onClick={onClose}>Done</Button>}>
      <div className="flex flex-col gap-4">
        {data === undefined ? (lost ? <Notice text={lost.message} /> : <Waiting text="Looking for the link" />) : <div className="flex items-center justify-between gap-4"><div><p>Anyone with the link</p><p className="text-meta text-fg-2">They see every audience’s results, without the cost or your team.</p></div><Switch label="Share with a link" disabled={busy} on={Boolean(data)} onChange={(on) => void act(async () => { await call(on ? "shares.createStudy" : "shares.removeStudy", { team, uuid }); refresh("shares.ofStudy"); })} /></div>}
        {link && <div className="flex gap-2"><Field label="Link" value={link} onChange={() => {}} readOnly onFocus={(e) => e.currentTarget.select()} /><Copy text={link} label="Copy link" kind="primary" /></div>}
        {error && <Notice text={error} />}
        <p className="text-meta text-fg-2">{t?.branding?.on ? `The page carries the ${t.branding.company} branding.` : "You can put your own logo and address on shared reports."} <ButtonLinkText href="/app/settings/branding">Branding</ButtonLinkText></p>
      </div>
    </Sheet>
  );
}
