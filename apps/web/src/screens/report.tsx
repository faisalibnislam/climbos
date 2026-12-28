"use client";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { unmet, answersAt, groupOf, byParts, countedIn, mainCount, marksOf, chatApp, checkedWhat, checks as squares, colorsOn, completed, onPlace, placeOf, endTitle, faceUrl, figureCss, overview, groupKinds, inParts, lookedAt, missedSound, NOT_FOR_PARTS, overviewCaution, partName, partsOf, stepDid, reportWords, groupRows, ids, isComplete, kindOf, isFriction, isSmall, needsCaution, noticedAd, one, reportPieces, scorecard, stopsSaid, technical, why, title, whole, about as summary, type Check, type CheckArea, type Finding, type GroupKind, type Run, type Visit, characterTag, scenePage, unsureNote, whyMissing } from "@climbos/engine";
import { calm } from "@/lib/calm";
import { call, refresh, useAct, useData } from "@/lib/call";
import { underPage } from "@/lib/headings";
import { download as fetchFile } from "@/lib/download";
import { plural, when } from "@/lib/format";
import { Button, ButtonLink, Card, Confirm, Copy, cx, Empty, Field, FRAME, Icon, IconButton, type IconName, inlineLink, Menu, Notice, Pad, PageHeader, Select, Sheet, Slider, Switch, Tabs, Tag, Tip, Waiting } from "@/ui/kit";
import { Ask, Fix, Translate } from "./after";
import { UsefulVote } from "./useful-vote";
import { type Anchor, CommentButton, CommentsPanel, CommentsProvider, CommentsToggle, showQuote, useStepThreads, useTextComments, useVisitorCounts } from "./comments";
import { manages, TestAgain, useApp, spends } from "./app";
import { Follow, severity } from "./problems";
import { BeforeAfter, FindingsView } from "./report-findings-extra";
import { GroupsExtra } from "./groups-extra";
import { SessionVideo } from "./visitor-player";
import { VisitorsTab } from "./visitors-extra";
import { togetherName } from "@/lib/journey";
import { AudienceBar } from "./study";
import { battleAnswers, choseSaid, HideNames } from "./report-battle";
import { CompareTab } from "./compare-extra";
import { SiteContext } from "./report-overview-extra";
import { SamenessNotice } from "./sameness-notice";
import { ResultHill, useSince } from "./result-hill";
import { SummaryTab } from "./report-summary";
import { stepAsked, StepPage } from "./step-page";
import { AccessReport, TechnicalExtra, type AccessFile } from "./report-technical-extra";
import { ExportSheet, ShareParts } from "./report-sharing";
import { Badge } from "./visitors";
import { CharacterTag } from "./character-tag";
import { RealResults } from "./real-results";
import { SeenFor, SeenNote } from "./seen-tag";
import { PanelChange } from "./panel-card";
import { FixAgainButton } from "./fix-again";
import { isNegative, moodIcon, StepPicture, type Stored } from "./test";
import { DeleteFiles, FilesGone, useCanDeleteFiles } from "./work-files";
import { quoteTab, sectionTab, tabAsked, tabsOf } from "@/lib/report-places";
import { climbable } from "@/lib/climb";
import { KindWords, RunHost, typeLook, wordsOf, type Tab as ReportTab } from "@/lib/test-types";
import { called, filedAs, headed } from "@/lib/called";

type Tab = ReportTab;
export type Go = (tab: Tab, visitor?: string, step?: number, /** Leaves the place it came from in the history, so Back returns there. */ keep?: boolean) => void;

export function Report({ run, info, again = () => {}, testAgain, testFully }: { run: Run; info: Stored; /** Reads the test again. */ again?: () => void; testAgain: () => void; testFully: () => void }) {
  const subject = run.setup.subject, [sheet, setSheet] = useState<"language" | "export" | null>(null);
  const { team, role } = useApp(), router = useRouter(), q = useSearchParams(), [shares, setShares] = useState(false), [deletes, setDeletes] = useState(false), [files, setFiles] = useState(false), canDeleteFiles = useCanDeleteFiles(info), { busy, error, act } = useAct(), [exporting, setExporting] = useState(false);
  const pieces = useMemo(() => reportPieces(run, (id) => faceUrl(id), (name) => `/api/images/${info.uuid}/${name}?team=${team}`), [run, info.uuid, team]), tabs = useMemo(() => tabsOf(run, pieces), [run, pieces]);
  const { tab, show } = tabAsked(q.get("tab"), tabs), ends = !byParts(run) && !run.setup.battle && climbable(run), at = ends ? stepAsked(q.get("at")) : null;
  const go: Go = (t, visitor, step, keep) => { const p = new URLSearchParams(t === "overview" ? {} : { tab: t }); if (visitor) { p.set("visitor", visitor); p.set("step", String(step ?? 0)); } history[keep ? "pushState" : "replaceState"](null, "", `${location.pathname}${p.size ? `?${p}` : ""}`); };
  const has = (t: Tab) => tabs.some((x) => x.id === t), watch = has("visitors") ? (visitor: string, step: number) => go("visitors", visitor, step, true) : undefined;
  // One problem has an address of its own. The tab draws first, then hears which one to open.
  const toFinding = useCallback((f: string) => { history.pushState(null, "", `${location.pathname}?tab=findings#${encodeURIComponent(f)}`); setTimeout(() => { dispatchEvent(new Event("hashchange")); setTimeout(() => document.getElementById(f)?.scrollIntoView({ block: "nearest", behavior: calm() ? "auto" : "smooth" }), 60); }, 60); }, []);
  // Everyone whose visit ended one way, over whichever tab asked for them.
  const fromHere = useRef(false), end = (n: number | null, how: "pushState" | "replaceState") => { const p = new URLSearchParams(location.search); if (n === null) p.delete("at"); else p.set("at", String(n)); history[how](null, "", `${location.pathname}${p.size ? `?${p}` : ""}`); }, onEnd = (n: number) => { fromHere.current = true; end(n, "pushState"); };
  const since = useSince(run, info), [picked, setPicked] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);
  /** A link inside a chart: to a problem, a step of a visit, or another chart, which can stand in another tab. */
  const follow = (e: React.MouseEvent) => {
    const id = (e.target as HTMLElement).closest(".rf a[href^='#']")?.getAttribute("href")?.slice(1);
    if (!id) return;
    e.preventDefault();
    const step = /^(V\d+)-(\d+)$/.exec(id), there = sectionTab(id, pieces), look = () => document.getElementById(id)?.scrollIntoView({ block: "start", behavior: calm() ? "auto" : "smooth" });
    if (step) return go("visitors", step[1], Number(step[2]) - 1, true);
    if (run.analysis?.findings.some((f) => f.id === id) && has("findings")) return toFinding(id);
    if (document.getElementById(id)) return look();
    if (there && has(there)) { go(there, undefined, undefined, true); setTimeout(look, 120); }
  };
  const placed = useCallback((a: Anchor) => quoteTab(a.quote ?? undefined, a.tab ?? undefined, run, pieces, tabs), [run, pieces, tabs]);
  const label = useCallback((a: Anchor) => {
    if (a.kind === "finding") return run.analysis?.findings.find((f) => f.id === a.key)?.title ?? "A problem";
    if (a.kind === "step") { const v = run.visits.find((x) => x.id === a.visit); return `${v ? `${v.persona.name}, ` : ""}step ${(a.step ?? 0) + 1}`; }
    if (a.kind === "text") return `Highlight in ${tabs.find((t) => t.id === placed(a))?.title ?? "Summary"}`;
    return "The whole report";
  }, [run, tabs, placed]);
  // Opens the part of the report a comment is about. The tab draws first, then the problem or the quote is found.
  const jump = useCallback((a: Anchor) => {
    if (a.kind === "step" && a.visit) return go("visitors", a.visit, a.step);
    if (a.kind === "finding") toFinding(a.key ?? "");
    if (a.kind === "text") { go(placed(a)); setTimeout(() => showQuote(body.current, a.quote ?? ""), 350); }
  }, [placed, toFinding]); // eslint-disable-line react-hooks/exhaustive-deps -- `go` only writes the address
  const download = (format: "pdf" | "html") => act(async () => {
    setExporting(true);
    try {
      await fetchFile(`/api/export/${info.uuid}?team=${team}&format=${format}&zone=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`, `${filedAs(info, subject)} report.${format}`);
    } finally { setExporting(false); }
  });
  return (
    <TestAgain.Provider value={testAgain}><RunHost.Provider value={info.host}><KindWords.Provider value={wordsOf(run.setup)}>
    <CommentsProvider uuid={info.uuid} label={label} jump={jump}>
      <PageHeader project={info.host} title={subject ? headed(subject, info.name) : run.site?.name ?? called(info)} subtitle={`${run.setup.battle ? "Competitor battle · " : ""}${subject ? `${typeLook(subject.type).title} for ` : ""}${called(info)} · ${when(info.date)}${chatApp(run.setup.visitorModel) ? ` · Made with ${chatApp(run.setup.visitorModel)}` : ""}`} tabs={<Tabs tabs={tabs} value={tab} onChange={(t) => go(t)} />}>
        {info.pair && <ButtonLink icon={togetherName(info.relation) ? "arrow-right" : "code-compare"} href={`/app/compare/${info.pair}`}>{togetherName(info.relation) ?? "Comparison"}</ButtonLink>}
        <CommentsToggle />
        <Menu trigger={<Button data-command="export" icon="ellipsis" disabled={busy}>More</Button>} items={[
          { title: "Export as PDF", icon: "arrow-up-from-bracket", onClick: () => void download("pdf") }, { title: "Export as a web page", icon: "arrow-up-from-bracket", onClick: () => void download("html") }, { title: "Export slides or chosen parts…", icon: "arrow-up-from-bracket", onClick: () => setSheet("export") }, { title: "Export in another language…", icon: "globe", onClick: () => setSheet("language") },
          // A page plays on a private scene address: the link opens the brand's own website.
          ...(!info.project ? [null, { title: "Open the website", icon: "arrow-up-right-from-square" as const, onClick: () => void window.open(subject ? `https://${info.host}` : run.setup.url, "_blank", "noreferrer") }] : []),
          ...(spends(role) && (canDeleteFiles || info.mine || manages(role)) ? [null, ...(canDeleteFiles ? [{ title: "Delete files…", onClick: () => setFiles(true) }] : []), ...(info.mine || manages(role) ? [{ title: "Delete report…", danger: true, onClick: () => setDeletes(true) }] : [])] : []),
        ]} />
        <Button icon="globe" onClick={() => setShares(true)}>Share</Button>
        {spends(role) && <Button data-command="again" kind="primary" icon="arrows-rotate" onClick={testAgain}>Test again</Button>}
      </PageHeader>
      {info.study && <AudienceBar study={info.study} current={info.uuid} />}
      <FilesGone info={info} />
      {(exporting || error) && <div className="shrink-0 px-gutter pt-4">{exporting ? <Waiting text="Preparing the file" /> : <Notice text={error!} />}</div>}
      <div className="flex min-h-0 flex-1">
        <div ref={body} onClick={follow} className="flex min-h-0 min-w-0 flex-1 flex-col">
          {at !== null ? <div key="step" data-report data-selectable className="relative min-h-0 flex-1 scroll-pb-20 overflow-y-auto"><StepPage run={run} id={info.uuid} at={at} onAt={(n) => end(n, "replaceState")} onBack={() => { if (fromHere.current) { fromHere.current = false; history.back(); } else end(null, "replaceState"); }} watch={watch} onFinding={has("findings") ? (f) => toFinding(f.id) : undefined} /></div>
            : tab === "visitors" ? <VisitorsTab key={show ?? "people"} run={run} id={info.uuid} visitor={q.get("visitor")} step={Number(q.get("step")) || 0} show={show} go={go}
              everyone={ends || pieces.people ? (open) => <Everyone html={pieces.people} hill={ends && <ResultHill run={run} since={since} picked={picked} onPick={setPicked} onStep={onEnd} watch={open} />} /> : undefined}
              groups={run.setup.quick || run.setup.battle ? undefined : <Groups run={run} />} />
            : <div key={tab} data-report data-selectable className="relative min-h-0 flex-1 scroll-pb-20 overflow-y-auto"><div className="px-gutter pb-28 pt-6"><div className={cx("mx-auto w-full", FRAME)}>
              {tab === "overview" ? (run.analysis ? <SummaryTab run={run} id={info.uuid} html={pieces.summary} tabs={tabs} go={go} onEnd={onEnd} watch={watch} notices={<Notices run={run} info={info} />}>
                <RealResults uuid={info.uuid} pair={info.pair ?? null} title={subject?.title} battle={run.setup.battle !== undefined} />{run.setup.quick && <QuickNext run={run} onClick={testFully} />}
              </SummaryTab> : <Unwritten run={run} id={info.uuid} />)
                : tab === "findings" ? <Findings run={run} id={info.uuid} html={pieces.problems} go={go} />
                : tab === "pages" ? <TabCharts html={pieces.pages} />
                : tab === "grade" ? <GradeTab run={run} info={info} html={pieces.grade} />
                : <CompareTab run={run} info={info} testAgain={testAgain} />}
            </div></div></div>}
        </div>
        <CommentsPanel />
      </div>
      <TextComments root={body} tab={tab} of={placed} />
      {sheet === "language" && <Translate uuid={info.uuid} file={filedAs(info, subject)} onClose={() => setSheet(null)} />}
      {sheet === "export" && <ExportSheet uuid={info.uuid} file={filedAs(info, subject)} battle={run.setup.battle !== undefined} onClose={() => setSheet(null)} />}
      {shares && <Share uuid={info.uuid} battle={run.setup.battle !== undefined} onClose={() => setShares(false)} />}
      {files && <DeleteFiles info={info} onClose={() => setFiles(false)} onDone={again} />}
      <Confirm open={deletes} title="Delete this report?" text="It goes away for the whole team, and shared links stop working. It can’t be brought back." actions={[{ title: "Delete", danger: true, onClick: () => void act(async () => { await call("runs.remove", { team, uuid: info.uuid }); refresh("runs.list"); router.push("/app"); }) }]} onClose={() => setDeletes(false)} />
    </CommentsProvider>
    </KindWords.Provider></RunHost.Provider></TestAgain.Provider>
  );
}
/** Highlighted text on the report: the Comment button, and the quotes of open threads marked. */
function TextComments({ root, tab, of }: { root: RefObject<HTMLDivElement | null>; tab: string; of: (a: Anchor) => string }) {
  const { button, style } = useTextComments(root, tab, of);
  return <>{style}{button}</>;
}

function QuickNext({ run, onClick }: { run: Run; onClick: () => void }) {
  const w = wordsOf(run.setup), site = !run.setup.subject;
  return <div className="flex flex-wrap items-center gap-4 rounded-card bg-lime-soft p-4"><div className="min-w-0 flex-1 basis-72"><p className="font-semibold">Want the full picture?</p><p>A full test has more {w.many}, grades for five areas, replays, groups and {site ? "technical checks" : "checks"}.</p></div><Button kind="primary" icon="play" onClick={onClick}>Set up a full test</Button></div>;
}
function Share({ uuid, battle, onClose }: { uuid: string; battle: boolean; onClose: () => void }) {
  const { team } = useApp(), { data, error: lost } = useData("shares.of", { team, uuid }), { data: t } = useData("teams.get", { team }), { busy, error, act } = useAct();
  const link = data ? (data.host ? `https://${data.host}/${data.share}` : `${location.origin}/r/${data.share}`) : null;
  return (
    <Sheet open title="Share this report" onClose={onClose} footer={<Button kind="primary" onClick={onClose}>Done</Button>}>
      <div className="flex flex-col gap-4">
        {data === undefined ? (lost ? <Notice text={lost.message} /> : <Waiting text="Looking for the link" />) : <div className="flex items-center justify-between gap-4"><div><p>Anyone with the link</p><p className="text-meta text-fg-2">They see the report, without its cost or your team.</p></div><Switch label="Share with a link" disabled={busy} on={Boolean(data)} onChange={(on) => void act(async () => { await call(on ? "shares.create" : "shares.remove", { team, uuid }); refresh("shares.of"); })} /></div>}
        {link && <div className="flex gap-2"><Field label="Link" value={link} onChange={() => {}} readOnly onFocus={(e) => e.currentTarget.select()} /><Copy text={link} label="Copy link" kind="primary" /></div>}
        {data && <ShareParts key={data.share} uuid={uuid} battle={battle} parts={data.parts} />}
        {data && battle && <HideNames uuid={uuid} on={data.hidesNames} />}
        {error && <Notice text={error} />}
        <p className="text-meta text-fg-2">{t?.branding?.on ? `The page carries the ${t.branding.company} branding.` : "You can put your own logo and address on shared reports."} <ButtonLinkText href="/app/settings/branding">Branding</ButtonLinkText></p>
      </div>
    </Sheet>
  );
}
export const ButtonLinkText = ({ href, children }: { href: string; children: ReactNode }) => <a href={href} className={inlineLink}>{children}</a>;

export function Section({ heading, note, children }: { heading: string; note?: string; children: ReactNode }) {
  return <section className="flex min-w-0 flex-col gap-3"><div><h2 className="text-section-title">{heading}</h2>{note && <p className="text-meta text-fg-2">{note}</p>}</div>{children}</section>;
}
export function Point({ icon, color = "text-fg-3", head, children }: { icon: IconName; color?: string; head?: string; children: ReactNode }) {
  return <li className="flex items-start gap-2.5"><Icon name={icon} size={14} className={cx("mt-0.5", color)} /><div>{head && <p className="font-semibold">{head}</p>}<p className={head && "text-fg-2"}>{children}</p></div></li>;
}
const look = `${colorsOn(".rf")}${figureCss}`;
/** The one size of a section's heading in a report, for the app's own and the engine's alike. */
export const SECTION = "text-[18px] font-semibold leading-6 tracking-[-0.01em]";
/** Charts in a tab of the report: headings in the app's size, and no gap above the first. */
export const TabCharts = ({ html }: { html: string }) => <div className="report-tab"><style>{tabLook}</style><Chart html={html} /></div>;
const tabLook = ".report-tab .rf-block{margin-top:40px}.report-tab .rf>:first-child,.report-tab .rf>.rf-pair:first-child .rf-block,.report-tab .rf-pair .rf-block{margin-top:0}.report-tab .rf-block>h2{font-size:18px;line-height:24px;letter-spacing:-.01em}.report-tab .rf-block>h2+p{max-width:88ch}";
/** Charts the engine draws as text. Everything from the test is escaped there. */
export const Chart = ({ html }: { html: string }) => <><style>{look}</style><div dangerouslySetInnerHTML={{ __html: underPage(html) }} /></>;
/** A report nobody wrote up, such as one whose visits all failed: the engine's own page. */
function Unwritten({ run, id }: { run: Run; id: string }) {
  const { team } = useApp(), html = useMemo(() => overview(run, (f) => faceUrl(f), (name) => `/api/images/${id}/${name}?team=${team}`, overviewCaution(run)), [run, id, team]);
  return <Chart html={html} />;
}
/** What to know before the counts: how a retest went, what the same people said last time, and people who agreed too much. Whoever chose means to go ahead, so in a battle that is no sign of buyers who all think alike. */
function Notices({ run, info }: { run: Run; info: Stored }) {
  return <>{info.retest && <><Retested run={run} info={info} /><BeforeAfter run={run} info={info} /></>}<PanelChange run={run} uuid={info.uuid} />{!run.setup.battle && <SamenessNotice run={run} />}</>;
}
/** Everyone at once: where each visit ended, then how the visits went and why they ended. */
function Everyone({ html, hill }: { html: string; hill: ReactNode }) {
  return <div data-report className="flex flex-col gap-10">{hill}{html && <TabCharts html={html} />}</div>;
}
/** The grade, what moved it, how it went over time and against other sites, and every check climbOS made itself. */
function GradeTab({ run, info, html }: { run: Run; info: Stored; html: string }) {
  const checks = (run.audit?.checks.length ?? 0) > 0;
  return <div className="flex flex-col gap-10">{html && <TabCharts html={html} />}<SiteContext run={run} info={info} />{checks && <section id="checks" className="flex flex-col gap-4">{(html || scorecard(run)) && <h2 className={SECTION}>Every check</h2>}<Technical run={run} place={info.place} uuid={info.uuid} file={{ id: info.uuid }} /></section>}</div>;
}

function Findings({ run, id, html, go }: { run: Run; id: string; /** What stops people buying, and what was promised and found. */ html: string; go: Go }) {
  const all = run.analysis?.findings ?? [], failed = run.audit?.checks.filter((c) => c.result === "fail").length ?? 0;
  const none = !all.length && (unmet(run) ? <Empty icon="circle-question" title="Nobody opened your website" text="So there is nothing to go by here. Why they went elsewhere is under Summary." /> : <Empty icon="circle-check" title="No problems stood out" text={`${wordsOf(run.setup).Many} ${countedIn(run) ? "had no trouble with it" : `got ${byParts(run) ? "through it" : "around"} without trouble`}.`} />);
  return (
    <div className="flex flex-col gap-6"><SeenNote run={run} />
      {none || <FindingsView run={run} id={id} all={all} card={(f) => <FindingCard key={f.id} run={run} id={id} finding={f} go={go} />} />}
      {failed > 0 && <p className="text-fg-2">{plural(failed, "check")} climbOS made itself failed too. <button type="button" className={inlineLink} onClick={() => { go("grade", undefined, undefined, true); setTimeout(() => document.getElementById("checks")?.scrollIntoView({ block: "start" }), 120); }}>See every check</button></p>}
      <Unsure run={run} id={id} />
      {html && <TabCharts html={html} />}
    </div>
  );
}
/** Findings a second look at the screens couldn't confirm, or that no quote and screen back up. */
export function Unsure({ run, id }: { run: Run; id: string }) {
  const all = run.analysis?.unsure ?? [];
  return all.length > 0 && <div className="pt-5"><Section heading="Check with people" note={unsureNote(run)}><ul className="flex flex-col gap-3">{all.map((f) => <li key={f.id} className="flex items-start gap-2"><div className="flex min-w-0 flex-1 items-start gap-2.5"><Icon name="circle-question" size={14} className="mt-0.5 text-fg-3" /><div><p className="font-semibold">{f.title}</p><p className="text-fg-2">{f.detail}</p>{f.shownWhy && <p className="text-meta text-fg-2">{f.shownWhy}</p>}</div></div><UsefulVote uuid={id} finding={f.id} /></li>)}</ul></Section></div>;
}
function Why({ run, finding: f }: { run: Run; finding: Finding }) {
  const w = why(run, f);
  return <p className="text-meta text-fg-2"><span className="font-semibold text-fg">Why it ranks here</span> {w.points.join(" ")} {w.confidence}{f.shown === "yes" ? ` A second look at ${lookedAt(run)} agreed.` : f.shown === "partly" ? ` A second look agreed in part${f.shownWhy ? `: ${f.shownWhy}` : "."}` : ""}</p>;
}
/** The answer to a retest, before everything else the visitors found. */
function Retested({ run, info }: { run: Run; info: Stored }) {
  const { team } = useApp(), { data } = useData("problems.list", { team, host: info.host }), p = data?.find((x) => x.key === info.retest), seen = run.analysis?.findings.find((f) => f.problem === info.retest), check = p?.measured && p.state === "fixed" && p.how === "measured";
  const w = wordsOf(run.setup), [icon, box, head, text]: [IconName, string, string, string] = seen ? ["triangle-exclamation", "bg-amber-soft", "The problem is still there", `${seen.visitors.length} of ${plural(completed(run).length, w.one)} hit it again.`]
    : check ? ["circle-check", "bg-lime-soft", "The problem is fixed", `climbOS measured it, and no ${w.one} hit it this time.`]
    : ["circle-question", "bg-surface-2", `No ${w.one} saw the problem this time`, `${plural(completed(run).length, w.one)} isn’t proof that it’s gone. If you fixed it, mark it as fixed on the Problems page.`];
  return <div className={cx("flex items-start gap-3 rounded-card p-4", box)}><Icon name={icon} size={18} className="mt-0.5" /><div className="min-w-0"><p className="font-semibold">{head}</p><p>{p ? `“${p.title}” ` : ""}{text}</p></div><ButtonLink size="small" href="/app/problems" className="ml-auto">Problems</ButtonLink></div>;
}
function FindingCard({ run, id, finding: f, go }: { run: Run; id: string; finding: Finding; go: Go }) {
  const evidence = f.evidence.flatMap((e) => { const visit = run.visits.find((v) => v.id === e.visitor), step = visit?.steps[e.step]; return visit && step ? [{ visit, step, words: e.words ?? step.act.comment }] : []; }), first = evidence.find((e) => e.step.part === undefined || e.step.screenshot), look = severity[f.severity], places = partsOf(run, f), quotes = f.evidence.flatMap((e) => e.quote ?? []);
  return (
    <article className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2"><Tag text={title("severity", f.severity)} icon={look.icon} tone={look.tone} /><SeenFor run={run} finding={f} /><span className="text-meta text-fg-2">{title("finding", f.area)} · {f.visitors.length} of {plural(completed(run).length, wordsOf(run.setup).one)}</span></div>
        <h2 className="text-pretty text-[18px] font-semibold leading-6 tracking-[-0.01em]">{f.title}</h2>{places.length > 0 && <p className="text-meta font-medium">In {inParts(places)}</p>}
      </div>
      <div className="flex flex-col gap-2 rounded-control bg-lime-soft p-3.5"><p className="font-semibold">How to fix it <span className="font-normal text-fg-2">({f.effort} effort)</span></p><p className="text-pretty">{f.recommendation}</p><div><Copy text={`${f.title}\n\n${f.recommendation}`} label="Copy the fix" kind="primary" /></div><Fix run={run} id={id} finding={f} /><FixAgainButton run={{ ...run, status: "finished" }} uuid={id} finding={f} /></div>
      <div className="flex flex-col gap-2"><h3 className="font-semibold">What happened</h3><p className="text-pretty">{f.detail}</p>
        {first && <button type="button" aria-label="See this step" onClick={() => go("visitors", first.visit.id, first.step.index, true)} className={cx("my-1", first.visit.device === "phone" ? "w-28" : "w-full max-w-80")}><StepPicture run={id} visit={first.visit} step={first.step} className="rounded-control border border-line-2" /></button>}
        {evidence.map((e, n) => <button key={n} type="button" onClick={() => go("visitors", e.visit.id, e.step.index, true)} className="flex items-start gap-2 rounded-chip text-left hover:bg-hover"><Badge person={e.visit.persona} size={24} /><span className="min-w-0 break-words">{e.words} <span className="text-fg-2">{e.visit.persona.name}, {e.visit.persona.age}{e.step.part ? `, at “${partName(e.step)}”` : ""}</span></span></button>)}
        {quotes.map((q) => <p key={q} dir="auto" className="text-fg-2">In the {reportWords(run).thing}: “{q}”</p>)}
        {f.evidence.flatMap((e) => e.on ?? []).map((on) => <p key={on} dir="auto" className="text-fg-2">What was on: {on}</p>)}
      </div>
      <Follow run={run} id={id} finding={f} />
      <div className="flex flex-col gap-2 border-t border-line pt-3"><Why run={run} finding={f} /><div className="flex flex-wrap items-center gap-1"><UsefulVote uuid={id} finding={f.id} /><CommentButton anchor={{ kind: "finding", key: f.id }} /></div></div>
    </article>
  );
}

/** A visit in the replay. In a combined report it comes from one audience's test, under a key that doesn't repeat. */
export type Entry = { key: string; uuid: string; visit: Visit; audience?: { name: string; color: string }; /** The test the visit came from, when it isn't the one on screen. */ run?: Run };
export function Replay({ run, id, visitor, step, go, entries, only }: { run?: Run; id?: string; visitor: string | null; step: number; go: Go; entries?: Entry[]; /** Keeps only the visits that pass, such as the Visitors tab's filters. */ only?: (e: Entry) => boolean }) {
  const visits = useMemo<Entry[]>(() => (entries ?? run!.visits.map((x) => ({ key: x.id, uuid: id!, visit: x }))).filter((e) => e.visit.steps.length && (!only || only(e))), [entries, run, id, only]);
  const e = visits.find((x) => x.key === visitor) ?? visits[0], v = e?.visit, list = useRef<HTMLUListElement>(null), owner = e?.run ?? run, left = owner && reportWords(owner).left;
  const i = v ? Math.min(Math.max(step, 0), v.steps.length - 1) : 0, counts = useVisitorCounts(), marks = useStepThreads(entries ? undefined : v?.id);
  useEffect(() => { list.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" }); }, [e?.key]);
  useEffect(() => {
    const key = (k: KeyboardEvent) => {
      if (!e || !v || k.metaKey || k.ctrlKey || k.altKey || (k.target as HTMLElement).closest("input, textarea, [role=slider], [role=dialog], [role=menu]")) return;
      const at = visits.indexOf(e), other = visits[at + (k.key === "ArrowUp" ? -1 : k.key === "ArrowDown" ? 1 : 0)];
      if (k.key === "ArrowLeft" && i > 0) go("visitors", e.key, i - 1);
      else if (k.key === "ArrowRight" && i < v.steps.length - 1) go("visitors", e.key, i + 1);
      else if ((k.key === "ArrowUp" || k.key === "ArrowDown") && other && other !== e) go("visitors", other.key, 0);
      else return;
      k.preventDefault();
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  });
  if (!e || !v) return <Empty icon="users" title="No visits" />;
  // The tag shows only on reports made since people were flagged, and follows the kind of test.
  const odd = (x: Visit, from = run) => { const why = from && characterTag(from, x); return why ? <CharacterTag why={why} /> : null; };
  const s = v.steps[i]!, sad = isNegative(s.act.mood), uuid = e.uuid;
  return (
    <div className="flex min-h-0 flex-1 max-md:flex-col [@media(max-height:600px)]:min-h-[440px] [@media(max-height:600px)]:shrink-0">
      <ul ref={list} className="flex shrink-0 gap-0.5 overflow-auto border-line-2 bg-surface-2 p-3 max-md:border-b md:w-54 md:flex-col md:border-r">
        {visits.map(({ key, visit: x, audience, run: from }) => <li key={key} className="shrink-0"><button type="button" aria-current={x === v || undefined} onClick={() => go("visitors", key, 0)} className={cx("flex min-h-11 w-full items-center gap-2 rounded-control px-2 py-1 text-left", x === v ? "bg-press" : "hover:bg-hover")}><Badge person={x.persona} size={30} /><span className="flex min-w-0 flex-1 flex-col"><span className="flex w-full min-w-0 items-center gap-1.5"><span className={cx("min-w-0 truncate", x === v && "font-medium")}>{x.persona.name}, {x.persona.age}</span>{odd(x, from)}</span>{audience && <span className="flex w-full items-center gap-1.5 truncate text-caption text-fg-2"><span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: audience.color }} />{audience.name}</span>}<span className={cx("w-full truncate text-caption font-normal", isFriction(x.leaveReason) ? "text-amber" : "text-fg-2")}>{isComplete(x) ? choseSaid(from ?? run, x) ?? ((from ?? run) && countedIn((from ?? run)!) ? x.persona.occupation : (from ?? run ? endTitle((from ?? run)!, x) : title("leave", x.leaveReason))) : whyMissing(x) ? "Couldn’t take part" : "Didn’t finish"}</span></span>{!entries && counts.get(x.id) ? <Tip text={plural(counts.get(x.id)!, "open thread")}><span className="flex items-center gap-1 text-caption tabular-nums text-sage"><Icon name="message" size={10} />{counts.get(x.id)}<span className="sr-only"> open {counts.get(x.id) === 1 ? "thread" : "threads"}</span></span></Tip> : null}</button></li>)}
      </ul>
      <div className="relative min-h-0 flex-1 scroll-pb-20 overflow-y-auto">
        <div className="mx-auto flex max-w-[808px] flex-col gap-3.5 p-gutter">
          <div className="flex items-start gap-3.5"><Badge person={v.persona} size={56} /><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h2 className="text-title">{v.persona.name}</h2>{odd(v, e.run ?? run)}</div><p className="text-fg-2">{e.audience ? `${e.audience.name} · ` : ""}{summary(v.persona)}{s.part === undefined && ` · ${title("device", v.device)}`}{v.persona.need !== "none" && ` · ${title("need", v.persona.need)}`}{missedSound(v) && " · Sound off"}</p>{v.situation && <p className="pt-1 text-fg-2">{v.situation}</p>}{whyMissing(v) && <p className="pt-1">{whyMissing(v)}. So nothing of theirs is counted.</p>}{(s.part === undefined || v.steps.some((x) => x.part && x.screenshot)) && <div className="pt-2"><SessionVideo uuid={uuid} visit={v} who={`${v.persona.name}, ${v.persona.age}`} /></div>}</div></div>
          {s.part !== undefined && !s.screenshot ? <p className="rounded-card bg-surface-2 px-5 py-6 font-display text-[24px] leading-[1.2] text-balance break-words">{s.part ? partName(s) : "The first look, among others"}</p>
            : <StepPicture run={uuid} visit={v} step={s} className={cx("mx-auto rounded-control border border-line-3", v.device === "phone" && s.part === undefined ? "h-115" : "w-full max-w-[672px]")} />}
          {marks.length > 0 && <StepMarks marks={marks} count={v.steps.length} at={i} pick={(n) => go("visitors", e.key, n)} />}
          <div className="flex items-center gap-2.5">
            <IconButton name="chevron-left" title="Previous step (←)" disabled={i === 0} onClick={() => go("visitors", e.key, i - 1)} />
            <Slider label="Step" value={i} max={v.steps.length - 1} disabled={v.steps.length < 2} valueText={`${i + 1} of ${v.steps.length}`} onChange={(n) => go("visitors", e.key, n)} className="flex-1" />
            <IconButton name="chevron-right" title="Next step (→)" disabled={i === v.steps.length - 1} onClick={() => go("visitors", e.key, i + 1)} />
            <span className="min-w-14 text-right tabular-nums text-fg-2">{i + 1} of {v.steps.length}</span>
          </div>
          <div className="flex flex-col gap-2 rounded-card border border-line-2 p-4">
            <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1"><p className="min-w-0 flex-1 basis-40 break-words font-semibold">{owner && countedIn(owner) ? partName(s) : stepDid(v, s, left)}</p><div className="flex shrink-0 items-center gap-1"><CommentButton anchor={{ kind: "step", visit: v.id, step: i }} /><Tag text={title("mood", s.act.mood)} icon={moodIcon[s.act.mood]} tone={sad ? "amber" : "gray"} /></div></div>
            <p>“{s.act.comment}”</p>
            {owner && answersAt(owner, s).map((a) => <p key={a.label} className="break-words"><span className="text-fg-2">{a.label}:</span> {a.text}</p>)}
            {s.act.own_words && <p dir="auto" className="text-fg-2">{s.act.own_words}</p>}
            {s.act.works?.trim() && <p className="flex gap-2 text-fg-2"><Icon name="circle-check" size={14} className="mt-0.5 text-sage" />{s.act.works}</p>}
            {s.act.issue && <p className="flex gap-2 text-amber"><Icon name="circle-exclamation" size={14} className="mt-0.5" />{s.act.issue}</p>}
            {s.nothingHappened && <p className="flex gap-2 text-fg-2"><Icon name="arrow-pointer" size={14} className="mt-0.5" />Nothing seemed to happen.</p>}
            {s.stoppedAt && <p className="flex gap-2 text-fg-2"><Icon name="hand" size={14} className="mt-0.5" />climbOS stopped “{s.stoppedAt}” before anything was sent.</p>}
            {owner && placeOf(owner, s) ? <p className="truncate text-meta text-fg-2">{onPlace(owner, s)}{s.site && ` · ${s.url}`}</p> : s.part === undefined ? <p className="truncate text-meta text-fg-2">{(owner && scenePage(owner.setup, s.url)) ?? s.url}</p> : s.act.want ? <p className="text-meta tabular-nums text-fg-2">Wanted to go on {s.act.want} of 5</p> : null}
          </div>
          <Answers visit={v} of={owner} />
          <Ask key={e.key} id={uuid} visit={v} type={run && kindOf(run.setup).type} />
        </div>
      </div>
    </div>
  );
}
/** Marks over the step slider where someone commented. */
function StepMarks({ marks, count, at, pick }: { marks: ReturnType<typeof useStepThreads>; count: number; at: number; pick: (step: number) => void }) {
  return (
    <div className="relative mx-10 h-4" aria-label="Steps with comments">
      {marks.map((t) => { const n = t.anchor.step ?? 0, open = !t.resolvedAt; return (
        <Tip key={t.id} text={`Step ${n + 1}: ${plural(t.comments.filter((c) => !c.deleted).length, "comment")}${open ? "" : ", resolved"}`}>
          <button type="button" aria-label={`Step ${n + 1} has comments`} onClick={() => pick(n)} style={{ left: `${count > 1 ? (n / (count - 1)) * 100 : 0}%` }}
            className={cx("absolute top-0 grid size-4 -translate-x-1/2 place-items-center rounded-full", n === at ? "bg-sage text-surface" : open ? "bg-lime-soft text-sage hover:bg-lime" : "bg-surface-2 text-fg-3")}><Icon name="message" size={8} /></button>
        </Tip>
      ); })}
    </div>
  );
}
function Answers({ visit: v, of }: { visit: Visit; /** The test the questions were about. */ of?: Run }) {
  const a = v.interview, w = of && reportWords(of), missed = Boolean(w?.hides && !noticedAd(v, of));
  if (!a) return null;
  const counted = of && countedIn(of), m = of && marksOf(of), about = m ? m.purpose : w?.parts ? `What the ${w.thing} is about` : w?.hides ? (w.it === "ad" ? "What the ad offers" : `What the ${w.it} was for`) : `What the ${w?.scene ? w.thing : "site"} is for`;
  const rows: [string, string][] = of?.setup.battle ? battleAnswers(of, v) : [[about, a.purpose], ...(missed ? [[`Noticed the ${w!.it}`, "No"] as [string, string]] : []), ["Ratings", m ? `${m.clarity} ${a.clarity} · ${m.ease} ${a.ease} · ${m.trust} ${a.trust} · ${m.again} ${a.would_return}, out of 5` : `Clarity ${a.clarity} · Ease ${a.ease} · Trust ${a.trust} · ${w?.hides || w?.scene || w?.parts ? w.again : "Would return"} ${a.would_return}, out of 5`], ...(w?.parts && a.could_do.length ? [["Remembers", a.could_do.join(", ")] as [string, string]] : []), [w?.parts ? "Would act on it" : "Would act", title("intent", a.intent)], ["Best", a.best], ["Worst", a.worst], ["Trust", a.trust_reason], ["Confusing words", a.confusing_words.join(", ")], ["Would change", a.one_change], ...stopsSaid(v), [w?.parts ? "Ended" : "Left", of ? endTitle(of, v) : title("leave", v.leaveReason)]];
  // Someone who never noticed the ad or post didn't judge it.
  const empty = missed ? ["Ratings", "Would act", "Trust"] : m ? ["Would act on it", "Ended"] : [];
  return <div className="pt-2"><Section heading={w?.parts ? "What they said after" : of?.setup.battle ? "What they chose" : "After the visit"}><dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">{rows.filter(([k, x]) => x && !empty.includes(k)).map(([k, x]) => <div key={k} className="contents"><dt className="text-fg-2">{k}</dt><dd>{x}</dd></div>)}</dl></Section></div>;
}

const head = "border-b border-line-2 pb-2 text-meta font-medium text-fg-2";
const groupName = (k: GroupKind) => (k === "audience" ? "Audience" : title("group", k));
/** In a combined report `kinds` starts with "audience", and `named` keeps the audiences in their order. */
export function Groups({ run, kinds: every = groupKinds, named }: { run: Run; kinds?: GroupKind[]; named?: string[] }) {
  const w = wordsOf(run.setup), { hides, it, parts } = reportWords(run), kinds = useMemo(() => (parts ? every.filter((k) => !NOT_FOR_PARTS.includes(k)) : every), [parts, every]), [kind, setKind] = useState<GroupKind>(kinds[0]!), rows = groupRows(kind, run, kind === "audience" ? named : undefined), notes = run.analysis?.groupNotes ?? [], main = mainCount(run), m = marksOf(run), got = countedIn(run) === "shelf" ? null : reportWords(run).got.replace(/^./, (x) => x.toUpperCase());
  return (
    <div className="flex flex-col gap-5">
      {notes.length > 0 && <Section heading="Differences that stood out"><ul className="flex flex-col gap-2">{notes.map((n) => <Point key={n} icon="arrow-right-arrow-left">{n}</Point>)}</ul></Section>}
      <div className="flex items-center gap-2.5"><span className="text-fg-2">Compare by</span><Select label="Compare by" value={kind} options={kinds} title={groupName} onChange={setKind} /></div>
      <div tabIndex={0} role="group" aria-label="Table" className="overflow-x-auto rounded-card border border-line-2 p-4"><table className="w-full tabular-nums"><thead><tr><th className={cx(head, "text-left")}>{groupName(kind)}</th>{[w.Many, ...(hides ? [`Noticed the ${it}`, `Could say what it ${it === "ad" ? "offers" : "was for"}`] : m ? (got ? [got] : []) : [parts ? "Could say what it is about" : "Understood"]), main ? main.title : parts ? "Put off" : "Problem exits", ...(m ? m.short : ["Clarity", "Ease", "Trust"])].map((h) => <th key={h} className={cx(head, "pl-4.5 text-right")}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((r) => <tr key={r.name} className={cx("[&>td]:pt-2", isSmall(r) && "text-fg-2")}><td>{r.name}</td>{[r.count, ...(hides ? [r.noticed] : []), ...(m && !got ? [] : [r.understood]), main ? completed(run).filter((v) => main.who.includes(v.id) && groupOf(kind, v) === r.name).length : r.friction, ...[r.clarity, r.ease, r.trust].map((x) => (r.noticed === 0 ? "–" : one(x)))].map((v, n) => <td key={n} className="text-right">{v}</td>)}</tr>)}</tbody></table></div>
      <div className="flex flex-col gap-1 text-meta text-fg-2"><p>Ratings are out of 5{hides && ` and come only from ${w.many} who noticed the ${it}`}. {m ? "" : parts ? `Put off are ${w.many} who stopped because something in it lost them, not those it isn’t for.` : `Problem exits are ${w.many} who left because something was hard, slow or broken.`}</p>{rows.some(isSmall) && <p>{hides ? `In gray rows, fewer than 3 noticed the ${it}.` : `Gray rows have one or two ${w.many}.`} They describe those individuals, not a group.</p>}{needsCaution(kind) && <p>Read this one with care: differences here can come from the AI model’s assumptions about people.</p>}</div>
      {kinds.length > 1 && !m && <GroupsExtra run={run} kinds={kinds} named={named} />}
    </div>
  );
}

const results: Record<Check["result"], [IconName, string, string]> = { pass: ["circle-check", "text-sage", "Pass"], warning: ["circle-exclamation", "text-amber", "Could be better"], fail: ["circle-xmark", "text-red", "Problem"], notChecked: ["circle-minus", "text-fg-3", "Not checked"] };
export function Technical({ run, place, uuid, file }: { run: Run; place: string; /** Shows the site's check history. */ uuid?: string; /** Whose accessibility report can be saved here. */ file?: AccessFile }) {
  const a = run.audit, score = a ? technical(a) : null, checked = checkedWhat(run) ?? (reportWords(run).serp ? "the ad’s words, the rules for ads and the landing page" : null);
  if (!a || (byParts(run) && !a.checks.length)) return <Empty icon="circle-minus" title={byParts(run) ? "No checks" : "No technical checks"} />;
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3"><p className="min-w-0 max-w-[88ch] flex-1 basis-72 text-fg-2">{byParts(run) ? `Counted by climbOS in the ${reportWords(run).thing} itself.` : checked ? `Checked by climbOS: ${checked}.` : `Measured by climbOS on ${plural(a.pages.length, "page")} with Safari’s engine, from ${place === "mac" ? "a Mac" : "a server in the United States"}.`}{score !== null && ` Technical score: ${whole(score)} of 100. ${checked ? "These checks don’t count toward the grade." : "Only the accessibility checks count toward the grade."}`}</p>{file && a.checks.some((c) => c.area === "accessibility") && <AccessReport run={run} file={file} />}</div>
      <Chart html={`<div class=rf>${squares(run)}</div>`} />
      <div className="divide-y divide-line-2 rounded-card border border-line-2">{ids<CheckArea>("check").map((area) => { const checks = a.checks.filter((c) => c.area === area), wrong = checks.filter((c) => c.result === "fail" || c.result === "warning").length; return checks.length > 0 && (
        <details key={area} className="group/area">
          <summary className="flex min-h-12 list-none items-center gap-3 px-4 py-2 outline-offset-[-2px] hover:bg-hover [&::-webkit-details-marker]:hidden"><Icon name="chevron-right" size={11} className="text-fg-3 transition-transform group-open/area:rotate-90" /><h3 className="font-semibold">{title("check", area)}</h3><span className="ml-auto text-meta tabular-nums text-fg-2">{wrong ? `${wrong} of ${plural(checks.length, "check")} to improve` : `${plural(checks.length, "check")}, nothing to improve`}</span></summary>
          <div className="divide-y divide-line border-t border-line">{checks.map((c) => { const [icon, color, word] = results[c.result]; return <div key={c.id} className="flex items-start gap-2.5 px-4 py-3"><Icon name={icon} label={word} className={cx("mt-0.5", color)} /><div className="min-w-0"><p className="font-semibold">{c.title}{c.weight === 0 && <span className="font-normal text-fg-2"> · Not graded</span>}</p><p className="text-fg-2">{c.detail}</p>{c.examples.length > 0 && <details className="group pt-1"><summary className="flex w-fit list-none items-center gap-1.5 rounded-tiny text-sage [&::-webkit-details-marker]:hidden"><Icon name="chevron-right" size={9} className="transition-transform group-open:rotate-90" />Examples</summary><ul className="flex flex-col gap-1 pt-1 text-meta text-fg-2">{c.examples.map((x, n) => <li key={n} className="line-clamp-3 break-all">{x}</li>)}</ul></details>}</div></div>; })}</div>
        </details>
      ); })}</div>
      {!byParts(run) && <TechnicalExtra run={run} uuid={uuid} />}
    </div>
  );
}

