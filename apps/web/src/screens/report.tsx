"use client";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { adSummary, unmet, answersAt, groupOf, byParts, countedIn, mainCount, MARKS, chatApp, checkedWhat, checks as squares, colorsOn, contents, contentsHtml, CONTEXT, completed, describe, onPlace, placeOf, docPart, endTitle, faceUrl, figureCss, overview, groupKinds, inboxSummary, inParts, leaveTitle, lookedAt, mainAct, missedSound, morePart, NOT_FOR_PARTS, overviewCaution, partName, partsOf, stepDid, reportWords, groupRows, ids, isComplete, kindOf, isFriction, isSmall, needsCaution, noGrade, noticedAd, one, scorecard, stats, stopsSaid, technical, why, title, whole, about as summary, type Check, type CheckArea, type Finding, type GroupKind, type Run, type Severity, type Visit, characterTag, scenePage, unsureNote, whyMissing } from "@climbos/engine";
import { calm } from "@/lib/calm";
import { call, refresh, useAct, useData } from "@/lib/call";
import { underPage } from "@/lib/headings";
import { download as fetchFile } from "@/lib/download";
import { plural, when } from "@/lib/format";
import { Button, ButtonLink, Card, Confirm, Copy, cx, Empty, Field, Grade, Icon, IconButton, type IconName, Menu, Meter, Notice, Pad, PageHeader, Scroll, Select, Sheet, Slider, Switch, Tabs, Tag, Tip, Waiting, inlineLink } from "@/ui/kit";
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
import { drawsHill, findingsTab, hasFindings, ResultHill, ResultTop, useSince, withoutFixes, withoutHeader } from "./result-hill";
import { stepAsked, StepPage } from "./step-page";
import { AccessReport, TechnicalExtra, type AccessFile } from "./report-technical-extra";
import { ExportSheet, ShareParts } from "./report-sharing";
import { Badge } from "./visitors";
import { CharacterTag } from "./character-tag";
import { RealResults } from "./real-results";
import { SocialCard } from "./social-card";
import { SeenFor, SeenNote } from "./seen-tag";
import { InboxCard } from "./inbox-card";
import { AdCard } from "./ad-card";
import { DocCard } from "./doc-card";
import { MoreCard } from "./more-card";
import { PanelChange } from "./panel-card";
import { FixAgainButton } from "./fix-again";
import { isNegative, moodIcon, StepPicture, type Stored } from "./test";
import { DeleteFiles, FilesGone, useCanDeleteFiles } from "./work-files";
import { KindWords, reportTabs, RunHost, typeLook, wordsOf, type Tab as ReportTab } from "@/lib/test-types";
import { called, filedAs, headed } from "@/lib/called";

type Tab = ReportTab;
export type Go = (tab: Tab, visitor?: string, step?: number, /** Leaves the place it came from in the history, so Back returns there. */ keep?: boolean) => void;

export function Report({ run, info, again = () => {}, testAgain, testFully }: { run: Run; info: Stored; /** Reads the test again. */ again?: () => void; testAgain: () => void; testFully: () => void }) {
  const tabs = reportTabs(run.setup), subject = run.setup.subject, [sheet, setSheet] = useState<"language" | "export" | null>(null);
  const { team, role } = useApp(), router = useRouter(), q = useSearchParams(), [shares, setShares] = useState(false), [deletes, setDeletes] = useState(false), [files, setFiles] = useState(false), canDeleteFiles = useCanDeleteFiles(info), { busy, error, act } = useAct(), [exporting, setExporting] = useState(false);
  const asked = q.get("tab") as Tab, tab = tabs.some((t) => t.id === asked) ? asked : "overview";
  const go: Go = (t, visitor, step, keep) => { const p = new URLSearchParams(t === "overview" ? {} : { tab: t }); if (visitor) { p.set("visitor", visitor); p.set("step", String(step ?? 0)); } history[keep ? "pushState" : "replaceState"](null, "", `${location.pathname}${p.size ? `?${p}` : ""}`); };
  const body = useRef<HTMLDivElement>(null);
  const label = useCallback((a: Anchor) => {
    if (a.kind === "finding") return run.analysis?.findings.find((f) => f.id === a.key)?.title ?? "A problem";
    if (a.kind === "step") { const v = run.visits.find((x) => x.id === a.visit); return `${v ? `${v.persona.name}, ` : ""}step ${(a.step ?? 0) + 1}`; }
    if (a.kind === "text") return `Highlight in ${tabs.find((t) => t.id === a.tab)?.title ?? "Overview"}`;
    return "The whole report";
  }, [run]); // eslint-disable-line react-hooks/exhaustive-deps -- `tabs` comes from the run
  // Opens the part of the report a comment is about. The tab draws first, then the problem or the quote is found.
  const jump = useCallback((a: Anchor) => {
    if (a.kind === "step" && a.visit) return go("visitors", a.visit, a.step);
    if (a.kind === "finding") { go("findings"); setTimeout(() => document.getElementById(a.key ?? "")?.scrollIntoView({ block: "start", behavior: calm() ? "auto" : "smooth" }), 120); }
    if (a.kind === "text") { go((a.tab as Tab) ?? "overview"); setTimeout(() => showQuote(body.current, a.quote ?? ""), 350); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- `go` only writes the address
  const download = (format: "pdf" | "html") => act(async () => {
    setExporting(true);
    try {
      await fetchFile(`/api/export/${info.uuid}?team=${team}&format=${format}&zone=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`, `${filedAs(info, subject)} report.${format}`);
    } finally { setExporting(false); }
  });
  return (
    <TestAgain.Provider value={testAgain}><RunHost.Provider value={info.host}><KindWords.Provider value={wordsOf(run.setup)}>
    <CommentsProvider uuid={info.uuid} label={label} jump={jump}>
      <PageHeader width="max-w-[1080px]" project={info.host} title={subject ? headed(subject, info.name) : run.site?.name ?? called(info)} subtitle={`${run.setup.battle ? "Competitor battle · " : ""}${subject ? `${typeLook(subject.type).title} for ` : ""}${called(info)} · ${when(info.date)}${chatApp(run.setup.visitorModel) ? ` · Made with ${chatApp(run.setup.visitorModel)}` : ""}`} tabs={<Tabs tabs={tabs} value={tab} onChange={(t) => go(t)} />}>
        {/* A page plays on a private scene address: the link opens the brand's own website. */}
        {!info.project && <Tip text="Open the website"><a href={subject ? `https://${info.host}` : run.setup.url} target="_blank" rel="noreferrer" aria-label="Open the website" className="grid size-8 place-items-center rounded-control border border-line-2 shadow-xs hover:bg-surface-2"><Icon name="arrow-up-right-from-square" size={13} /></a></Tip>}
        <CommentsToggle />
        <Button icon="globe" onClick={() => setShares(true)}>Share</Button>
        <Menu trigger={<Button data-command="export" icon="arrow-up-from-bracket" disabled={busy}>Export</Button>} items={[{ title: "PDF", onClick: () => void download("pdf") }, { title: "Web page", onClick: () => void download("html") }, { title: "Slides or chosen parts…", onClick: () => setSheet("export") }, { title: "In another language…", onClick: () => setSheet("language") }]} />
        {info.pair && <ButtonLink icon={togetherName(info.relation) ? "arrow-right" : "code-compare"} href={`/app/compare/${info.pair}`}>{togetherName(info.relation) ?? "Comparison"}</ButtonLink>}
        {spends(role) && <Button data-command="again" icon="arrows-rotate" onClick={testAgain}>Test again</Button>}
        {spends(role) && <Menu trigger={<IconButton name="ellipsis" title="More" />} items={[...(canDeleteFiles ? [{ title: "Delete files…", onClick: () => setFiles(true) }] : []), ...(info.mine || manages(role) ? [{ title: "Delete report…", danger: true, onClick: () => setDeletes(true) }] : [])]} />}
      </PageHeader>
      {info.study && <AudienceBar study={info.study} current={info.uuid} />}
      <FilesGone info={info} />
      {(exporting || error) && <div className="shrink-0 px-gutter pt-4">{exporting ? <Waiting text="Preparing the file" /> : <Notice text={error!} />}</div>}
      <div className="flex min-h-0 flex-1">
        <div ref={body} className="flex min-h-0 min-w-0 flex-1 flex-col">
          {tab === "visitors" ? <VisitorsTab run={run} id={info.uuid} visitor={q.get("visitor")} step={Number(q.get("step")) || 0} go={go} /> : tab === "overview" ? <Overview run={run} id={info.uuid} info={info} go={go} at={stepAsked(q.get("at"))} testFully={testFully} /> : (
            <Scroll key={tab} width="max-w-[1080px]"><div data-selectable>{tab === "findings" ? <Findings run={run} id={info.uuid} go={go} /> : tab === "groups" ? <Groups run={run} /> : tab === "technical" ? <Technical run={run} place={info.place} uuid={info.uuid} file={{ id: info.uuid }} /> : <CompareTab run={run} info={info} testAgain={testAgain} />}</div></Scroll>
          )}
        </div>
        <CommentsPanel />
      </div>
      <TextComments root={body} tab={tab} />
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
function TextComments({ root, tab }: { root: RefObject<HTMLDivElement | null>; tab: string }) {
  const { button, style } = useTextComments(root, tab);
  return <>{style}{button}</>;
}

function QuickNext({ run, onClick }: { run: Run; onClick: () => void }) {
  const w = wordsOf(run.setup), site = !run.setup.subject;
  return <div className="mt-8 flex flex-wrap items-center gap-4 rounded-card bg-lime-soft p-4"><div className="min-w-0 flex-1 basis-72"><p className="font-semibold">Want the full picture?</p><p>A full test has more {w.many}, grades for five areas, replays, groups and {site ? "technical checks" : "checks"}.</p></div><Button kind="primary" icon="play" onClick={onClick}>Set up a full test</Button></div>;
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
/** Charts the engine draws as text. Everything from the test is escaped there. */
export const Chart = ({ html }: { html: string }) => <><style>{look}</style><div dangerouslySetInnerHTML={{ __html: underPage(html) }} /></>;
/** The verdict and the first fixes, the hill, then the same charts a shared report shows. Their marks and findings open the tab that explains them. */
function Overview({ run, id: uuid, info, go, at, testFully }: { run: Run; id: string; info: Stored; go: Go; /** One step of the hill. */ at: number | null; testFully: () => void }) {
  const { team } = useApp(), html = useMemo(() => overview(run, (id) => faceUrl(id), (name) => `/api/images/${uuid}/${name}?team=${team}`, overviewCaution(run)), [run, uuid, team]);
  const drawn = Boolean(run.analysis && (scorecard(run) || run.setup.condition || noGrade(run))), rest = useMemo(() => { const own = drawn && drawsHill(run) ? withoutHeader(html) : null; return own === null ? null : withoutFixes(own, Boolean(run.setup.quick)); }, [drawn, run, html]), battle = run.setup.battle !== undefined, hill = !byParts(run) && !battle, [picked, setPicked] = useState<string | null>(null), since = useSince(run, info), fromHill = useRef(false);
  const toc = useMemo(() => { const [result, ...parts] = contents(rest ?? html); return `<div class=rf>${contentsHtml(rest === null || !hill ? [result!, ...parts] : [result!, { id: "where-people-stopped", name: "Where they stopped" }, ...parts])}</div>`; }, [rest, html, hill]);
  const visits = reportTabs(run.setup).some((t) => t.id === "visitors"), watch = visits ? (visitor: string, step: number) => go("visitors", visitor, step, true) : undefined;
  const show = (n: number | null, how: "pushState" | "replaceState") => history[how](null, "", `${location.pathname}${n === null ? "" : `?at=${n}`}`);
  const toFinding = (f: string) => { go("findings", undefined, undefined, true); setTimeout(() => document.getElementById(f)?.scrollIntoView({ block: "start" }), 120); };
  const fix = findingsTab(run) && hasFindings(run) ? () => go("findings", undefined, undefined, true) : undefined;
  if (rest !== null && at !== null && hill) return <div key="step" data-report data-selectable className="relative min-h-0 flex-1 scroll-pb-20 overflow-y-auto"><StepPage run={run} id={uuid} at={at} onAt={(n) => show(n, "replaceState")} onBack={() => { if (fromHill.current) { fromHill.current = false; history.back(); } else show(null, "replaceState"); }} watch={watch} onFinding={findingsTab(run) ? (f) => toFinding(f.id) : undefined} /></div>;
  const jump = (e: React.MouseEvent) => {
    const id = (e.target as HTMLElement).closest("a[href^='#']")?.getAttribute("href")?.slice(1);
    if (!id) return;
    e.preventDefault();
    const here = document.getElementById(id);
    if (here && (id === "result" || id === "where-people-stopped" || here.closest(".rf"))) return here.scrollIntoView({ block: "start", behavior: calm() ? "auto" : "smooth" });
    const step = /^(V\d+)-(\d+)$/.exec(id);
    if (step) go("visitors", step[1], Number(step[2]) - 1); else { go("findings"); requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView()); }
  };
  return (
    <div key="hill" data-report data-selectable className="rf-has-toc relative min-h-0 flex-1 scroll-pb-20 overflow-y-auto">
      <div className="px-gutter pb-12 pt-6"><div className="mx-auto w-full max-w-[1080px]">
        {rest !== null && <div className={hill ? "mb-9" : "mb-4"}><ResultTop run={run} id={uuid} onFix={fix} fixes={!battle} /></div>}
        {info.retest && <><Retested run={run} info={info} /><BeforeAfter run={run} info={info} /></>}
        <PanelChange run={run} uuid={info.uuid} />
        {/* The line of who stayed, first in what follows, takes the hill’s place for a book or a film. */}
        {rest !== null && hill && <div className="mb-9"><ResultHill run={run} since={since} picked={picked} onPick={setPicked} onStep={(n) => { fromHill.current = true; show(n, "pushState"); }} watch={watch} /></div>}
        {drawn && <div onClick={jump}>
          {/* Whoever chose means to go ahead, so in a battle that is no sign of buyers who all think alike. */}
          {!battle && <SamenessNotice run={run} />}
          <SeenNote run={run} />
          <div className="grid grid-cols-[minmax(0,1fr)] gap-8 min-[1180px]:grid-cols-[168px_minmax(0,1fr)]">
            <aside aria-label="Contents" className="sticky top-6 -ml-2.5 max-h-[calc(100dvh-160px)] self-start overflow-y-auto [scrollbar-width:none] max-[1179px]:hidden"><Chart html={toc} /></aside>
            <div className="min-w-0"><Parts html={rest ?? html} run={run} info={info} go={go} /></div>
          </div>
        </div>}
        <RealResults uuid={info.uuid} pair={info.pair ?? null} title={run.setup.subject?.title} battle={battle} />{run.setup.quick && <QuickNext run={run} onClick={testFully} />}
      </div></div>
    </div>
  );
}

/** The overview's charts, with the site's grade over time and benchmarks after the five-line summary. An email test's inbox card, a search ad test's results-page card or the card of a feed, article, profile, design, document or job post comes next, or right after the verdict in a quick check. */
export function Parts({ html, run, info, go }: { html: string; run: Run; info: Stored; go: Go }) {
  // A quick check has no replays to open.
  const open = reportTabs(run.setup).some((t) => t.id === "visitors") ? (visitor: string, step: number) => go("visitors", visitor, step) : undefined;
  const [head, rest] = html.split(CONTEXT), card = morePart(run) ? <MoreCard run={run} open={open} /> : inboxSummary(run) ? <InboxCard run={run} /> : adSummary(run) ? <AdCard run={run} /> : mainAct(run) ? <SocialCard run={run} /> : docPart(run) && <DocCard run={run} open={open} />;
  if (rest !== undefined) return <><Chart html={`${head}</div>`} /><SiteContext run={run} info={info} />{card}<Chart html={`<div class=rf>${rest}`} /></>;
  const end = html.indexOf("</header>"), cut = end + "</header>".length;
  // Without a header, the app drew it above: the card comes first.
  if (card && end < 0) return <>{card}<Chart html={html} /></>;
  return card ? <><Chart html={`${html.slice(0, cut)}</div>`} />{card}<Chart html={`<div class=rf>${html.slice(cut)}`} /></> : <Chart html={html} />;
}

function Findings({ run, id, go }: { run: Run; id: string; go: Go }) {
  const all = run.analysis?.findings ?? [];
  useEffect(() => { if (location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView(); }, []); // a link from the Problems page
  if (!all.length && unmet(run)) return <><Empty icon="circle-question" title="Nobody opened your website" text="So there is nothing to go by here. Why they went elsewhere is under Overview." /><Unsure run={run} id={id} /></>;
  if (!all.length) return <><Empty icon="circle-check" title="No problems stood out" text={`${wordsOf(run.setup).Many} ${countedIn(run) ? "had no trouble with it" : `got ${byParts(run) ? "through it" : "around"} without trouble`}.`} /><Unsure run={run} id={id} /></>;
  return <div className="flex flex-col gap-3"><FindingsView run={run} id={id} all={all} card={(f) => <FindingCard key={f.id} run={run} id={id} finding={f} go={go} />} /><Unsure run={run} id={id} /></div>;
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
  return <div className={cx("mb-8 flex items-start gap-3 rounded-card p-4", box)}><Icon name={icon} size={18} className="mt-0.5" /><div className="min-w-0"><p className="font-semibold">{head}</p><p>{p ? `“${p.title}” ` : ""}{text}</p></div><ButtonLink size="small" href="/app/problems" className="ml-auto">Problems</ButtonLink></div>;
}
function FindingCard({ run, id, finding: f, go }: { run: Run; id: string; finding: Finding; go: Go }) {
  const evidence = f.evidence.flatMap((e) => { const visit = run.visits.find((v) => v.id === e.visitor), step = visit?.steps[e.step]; return visit && step ? [{ visit, step }] : []; }), first = evidence.find((e) => e.step.part === undefined || e.step.screenshot), look = severity[f.severity], places = partsOf(run, f), quotes = f.evidence.flatMap((e) => e.quote ?? []);
  return (
    <article id={f.id} className="flex flex-wrap items-start gap-4.5 rounded-card border border-line-2 bg-surface p-5">
      <div className="flex min-w-0 flex-1 basis-80 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2"><Tag text={title("severity", f.severity)} icon={look.icon} tone={look.tone} /><SeenFor run={run} finding={f} /><span className="text-meta text-fg-2">{title("finding", f.area)} · {f.visitors.length} of {plural(completed(run).length, wordsOf(run.setup).one)}</span><span className="ml-auto flex items-center gap-1"><UsefulVote uuid={id} finding={f.id} /><CommentButton anchor={{ kind: "finding", key: f.id }} /></span></div>
        <h2 className="text-title">{f.title}</h2>{places.length > 0 && <p className="text-meta font-medium">In {inParts(places)}</p>}<p className="text-fg-2">{f.detail}</p><Why run={run} finding={f} />
        <div className="my-1 rounded-control bg-lime-soft p-3.5"><p className="font-semibold">Fix ({f.effort} effort)</p><p>{f.recommendation}</p><Fix run={run} id={id} finding={f} /><FixAgainButton run={{ ...run, status: "finished" }} uuid={id} finding={f} /><Follow run={run} id={id} finding={f} /></div>
        {evidence.map((e, n) => <button key={n} type="button" onClick={() => go("visitors", e.visit.id, e.step.index)} className="flex items-start gap-2 rounded-chip text-left hover:bg-hover"><Badge person={e.visit.persona} size={24} /><span>{e.step.act.comment} <span className="text-fg-2">{e.visit.persona.name}, {e.visit.persona.age}{e.step.part ? `, at “${partName(e.step)}”` : ""}</span></span></button>)}
        {quotes.map((q) => <p key={q} dir="auto" className="text-fg-2">In the {reportWords(run).thing}: “{q}”</p>)}
        {f.evidence.flatMap((e) => e.on ?? []).map((on) => <p key={on} dir="auto" className="text-fg-2">What was on: {on}</p>)}
      </div>
      {first && <button type="button" aria-label="See this step" onClick={() => go("visitors", first.visit.id, first.step.index)} className={first.visit.device === "phone" ? "w-28" : "w-60"}><StepPicture run={id} visit={first.visit} step={first.step} className="rounded-control border border-line-2" /></button>}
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
  const counted = of && countedIn(of), m = counted && MARKS[counted], about = m ? m.purpose : w?.parts ? `What the ${w.thing} is about` : w?.hides ? (w.it === "ad" ? "What the ad offers" : `What the ${w.it} was for`) : `What the ${w?.scene ? w.thing : "site"} is for`;
  const rows: [string, string][] = of?.setup.battle ? battleAnswers(of, v) : [[about, a.purpose], ...(missed ? [[`Noticed the ${w!.it}`, "No"] as [string, string]] : []), ["Ratings", m ? `${m.clarity} ${a.clarity} · ${m.ease} ${a.ease} · ${m.trust} ${a.trust} · ${m.again} ${a.would_return}, out of 5` : `Clarity ${a.clarity} · Ease ${a.ease} · Trust ${a.trust} · ${w?.hides || w?.scene || w?.parts ? w.again : "Would return"} ${a.would_return}, out of 5`], ...(w?.parts && a.could_do.length ? [["Remembers", a.could_do.join(", ")] as [string, string]] : []), [w?.parts ? "Would act on it" : "Would act", title("intent", a.intent)], ["Best", a.best], ["Worst", a.worst], ["Trust", a.trust_reason], ["Confusing words", a.confusing_words.join(", ")], ["Would change", a.one_change], ...stopsSaid(v), [w?.parts ? "Ended" : "Left", of ? endTitle(of, v) : title("leave", v.leaveReason)]];
  // Someone who never noticed the ad or post didn't judge it.
  const empty = missed ? ["Ratings", "Would act", "Trust"] : m ? ["Would act on it", "Ended"] : [];
  return <div className="pt-2"><Section heading={w?.parts ? "What they said after" : of?.setup.battle ? "What they chose" : "After the visit"}><dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">{rows.filter(([k, x]) => x && !empty.includes(k)).map(([k, x]) => <div key={k} className="contents"><dt className="text-fg-2">{k}</dt><dd>{x}</dd></div>)}</dl></Section></div>;
}

const head = "border-b border-line-2 pb-2 text-meta font-medium text-fg-2";
const groupName = (k: GroupKind) => (k === "audience" ? "Audience" : title("group", k));
/** In a combined report `kinds` starts with "audience", and `named` keeps the audiences in their order. */
export function Groups({ run, kinds: every = groupKinds, named }: { run: Run; kinds?: GroupKind[]; named?: string[] }) {
  const w = wordsOf(run.setup), { hides, it, parts } = reportWords(run), kinds = useMemo(() => (parts ? every.filter((k) => !NOT_FOR_PARTS.includes(k)) : every), [parts, every]), [kind, setKind] = useState<GroupKind>(kinds[0]!), rows = groupRows(kind, run, kind === "audience" ? named : undefined), notes = run.analysis?.groupNotes ?? [], main = mainCount(run), m = countedIn(run) && MARKS[countedIn(run)!], got = countedIn(run) === "shelf" ? null : reportWords(run).got.replace(/^./, (x) => x.toUpperCase());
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
      <p className="text-fg-2">{byParts(run) ? `Counted by climbOS in the ${reportWords(run).thing} itself.` : checked ? `Checked by climbOS: ${checked}.` : `Measured by climbOS on ${plural(a.pages.length, "page")} with Safari’s engine, from ${place === "mac" ? "a Mac" : "a server in the United States"}.`}{score !== null && ` Technical score: ${whole(score)} of 100. ${checked ? "These checks don’t count toward the grade." : "Only the accessibility checks count toward the grade."}`}</p>
      <div className="rounded-card border border-line-2 p-4"><Chart html={`<div class=rf>${squares(run)}</div>`} /></div>
      {ids<CheckArea>("check").map((area) => { const checks = a.checks.filter((c) => c.area === area); return checks.length > 0 && <Card key={area} title={title("check", area)} action={area === "accessibility" && file && <AccessReport run={run} file={file} />}>{checks.map((c) => { const [icon, color, word] = results[c.result]; return <Pad key={c.id} className="flex items-start gap-2.5"><Icon name={icon} label={word} className={cx("mt-0.5", color)} /><div className="min-w-0"><p className="font-semibold">{c.title}{c.weight === 0 && <span className="font-normal text-fg-2"> · Not graded</span>}</p><p className="text-fg-2">{c.detail}</p>{c.examples.length > 0 && <details className="group pt-1"><summary className="flex w-fit list-none items-center gap-1.5 rounded-tiny text-sage [&::-webkit-details-marker]:hidden"><Icon name="chevron-right" size={9} className="transition-transform group-open:rotate-90" />Examples</summary><ul className="flex flex-col gap-1 pt-1 text-meta text-fg-2">{c.examples.map((x) => <li key={x} className="line-clamp-3 break-all">{x}</li>)}</ul></details>}</div></Pad>; })}</Card>; })}
      {!byParts(run) && <TechnicalExtra run={run} uuid={uuid} />}
    </div>
  );
}

