"use client";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { changes, checks as squares, colorsOn, compare, completed, describe, faceUrl, figureCss, overview, everyVisit, groupKinds, groupRows, ids, isComplete, isFriction, isSmall, needsCaution, NOISE, one, scorecard, stats, technical, why, title, whole, about as summary, type Check, type CheckArea, type Finding, type GroupKind, type Run, type Severity, type Visit } from "@climbos/engine";
import { earlierOf } from "@climbos/cloud/same";
import { call, refresh, useAct, useData } from "@/lib/call";
import { download as fetchFile } from "@/lib/download";
import { plural, when } from "@/lib/format";
import { Button, ButtonLink, Card, Confirm, Copy, cx, Empty, Field, Grade, Icon, IconButton, type IconName, Menu, Meter, Notice, Pad, PageHeader, Scroll, Select, Sheet, Slider, Switch, Tabs, Tag, textLink, Tip, Waiting } from "@/ui/kit";
import { Ask, Fix, Translate } from "./after";
import { type Anchor, CommentButton, CommentsPanel, CommentsProvider, CommentsToggle, showQuote, useStepThreads, useTextComments, useVisitorCounts } from "./comments";
import { manages, useApp, spends } from "./app";
import { Follow, severity } from "./problems";
import { AudienceBar } from "./study";
import { TechnicalExtra } from "./report-technical-extra";
import { ExportSheet, ShareParts } from "./report-sharing";
import { Badge } from "./visitors";
import { isNegative, moodIcon, StepPicture, type Stored } from "./test";

const TABS = [["overview", "Overview"], ["findings", "Findings"], ["visitors", "Visitors"], ["groups", "Groups"], ["technical", "Technical"], ["compare", "Compare"]] as const;
type Tab = (typeof TABS)[number][0];
export type Go = (tab: Tab, visitor?: string, step?: number) => void;

export function Report({ run, info, testAgain, testFully }: { run: Run; info: Stored; testAgain: () => void; testFully: () => void }) {
  const tabs = run.setup.quick ? TABS.filter(([t]) => t === "overview" || t === "visitors") : TABS, [sheet, setSheet] = useState<"language" | "folder" | "export" | null>(null);
  const { team, role } = useApp(), router = useRouter(), q = useSearchParams(), [shares, setShares] = useState(false), [deletes, setDeletes] = useState(false), { busy, error, act } = useAct(), [exporting, setExporting] = useState(false);
  const asked = q.get("tab") as Tab, tab = tabs.some(([t]) => t === asked) ? asked : "overview";
  const go: Go = (t, visitor, step) => { const p = new URLSearchParams(t === "overview" ? {} : { tab: t }); if (visitor) { p.set("visitor", visitor); p.set("step", String(step ?? 0)); } history.replaceState(null, "", `${location.pathname}${p.size ? `?${p}` : ""}`); };
  const body = useRef<HTMLDivElement>(null);
  const label = useCallback((a: Anchor) => {
    if (a.kind === "finding") return run.analysis?.findings.find((f) => f.id === a.key)?.title ?? "A problem";
    if (a.kind === "step") { const v = run.visits.find((x) => x.id === a.visit); return `${v ? `${v.persona.name}, ` : ""}step ${(a.step ?? 0) + 1}`; }
    if (a.kind === "text") return `Highlight in ${TABS.find(([t]) => t === a.tab)?.[1] ?? "Overview"}`;
    return "The whole report";
  }, [run]);
  // Opens the part of the report a comment is about. The tab draws first, then the problem or the quote is found.
  const jump = useCallback((a: Anchor) => {
    if (a.kind === "step" && a.visit) return go("visitors", a.visit, a.step);
    if (a.kind === "finding") { go("findings"); setTimeout(() => document.getElementById(a.key ?? "")?.scrollIntoView({ block: "start", behavior: "smooth" }), 120); }
    if (a.kind === "text") { go((a.tab as Tab) ?? "overview"); setTimeout(() => showQuote(body.current, a.quote ?? ""), 350); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- `go` only writes the address
  const download = (format: "pdf" | "html") => act(async () => {
    setExporting(true);
    try {
      await fetchFile(`/api/export/${info.uuid}?team=${team}&format=${format}&zone=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`, `${info.host} report.${format}`);
    } finally { setExporting(false); }
  });
  return (
    <CommentsProvider uuid={info.uuid} label={label} jump={jump}>
      <PageHeader width="max-w-[1080px]" title={run.site?.name ?? info.host} subtitle={`${info.host} · ${when(info.date)}`} tabs={<Tabs tabs={tabs.map(([id, name]) => ({ id, title: name }))} value={tab} onChange={(t) => go(t)} />}>
        <Tip text="Open the website"><a href={run.setup.url} target="_blank" rel="noreferrer" aria-label="Open the website" className="grid size-8 place-items-center rounded-control border border-line-2 shadow-xs hover:bg-surface-2"><Icon name="arrow-up-right-from-square" size={13} /></a></Tip>
        <CommentsToggle />
        <Button icon="globe" onClick={() => setShares(true)}>Share</Button>
        <Menu trigger={<Button data-command="export" icon="arrow-up-from-bracket" disabled={busy}>Export</Button>} items={[{ title: "PDF", onClick: () => void download("pdf") }, { title: "Web page", onClick: () => void download("html") }, { title: "Slides or chosen parts…", onClick: () => setSheet("export") }, { title: "In another language…", onClick: () => setSheet("language") }]} />
        {info.pair && <ButtonLink icon="code-compare" href={`/app/compare/${info.pair}`}>Comparison</ButtonLink>}
        {spends(role) && <Button data-command="again" icon="arrows-rotate" onClick={testAgain}>Test again</Button>}
        {spends(role) && <Menu trigger={<IconButton name="ellipsis" title="More" />} items={[{ title: "Folder and email…", onClick: () => setSheet("folder") }, ...(info.mine || manages(role) ? [{ title: "Delete report…", danger: true, onClick: () => setDeletes(true) }] : [])]} />}
      </PageHeader>
      {info.study && <AudienceBar study={info.study} current={info.uuid} />}
      {(exporting || error) && <div className="shrink-0 px-gutter pt-4">{exporting ? <Waiting text="Preparing the file" /> : <Notice text={error!} />}</div>}
      <div className="flex min-h-0 flex-1">
        <div ref={body} className="flex min-h-0 min-w-0 flex-1 flex-col">
          {tab === "visitors" ? <Replay run={run} id={info.uuid} visitor={q.get("visitor")} step={Number(q.get("step")) || 0} go={go} /> : (
            <Scroll key={tab} width="max-w-[1080px]">{tab === "overview" ? <>{info.retest && <Retested run={run} info={info} />}<Overview run={run} id={info.uuid} go={go} />{run.setup.quick && <QuickNext onClick={testFully} />}</> : tab === "findings" ? <Findings run={run} id={info.uuid} go={go} /> : tab === "groups" ? <Groups run={run} /> : tab === "technical" ? <Technical run={run} place={info.place} uuid={info.uuid} /> : <Compare run={run} info={info} testAgain={testAgain} />}</Scroll>
          )}
        </div>
        <CommentsPanel />
      </div>
      <TextComments root={body} tab={tab} />
      {sheet === "language" && <Translate uuid={info.uuid} host={info.host} onClose={() => setSheet(null)} />}
      {sheet === "folder" && <InFolder info={info} onClose={() => setSheet(null)} />}
      {sheet === "export" && <ExportSheet uuid={info.uuid} host={info.host} onClose={() => setSheet(null)} />}
      {shares && <Share uuid={info.uuid} onClose={() => setShares(false)} />}
      <Confirm open={deletes} title="Delete this report?" text="It goes away for the whole team, and shared links stop working. It can’t be brought back." actions={[{ title: "Delete", danger: true, onClick: () => void act(async () => { await call("runs.remove", { team, uuid: info.uuid }); refresh("runs.list"); router.push("/app"); }) }]} onClose={() => setDeletes(false)} />
    </CommentsProvider>
  );
}
/** Highlighted text on the report: the Comment button, and the quotes of open threads marked. */
function TextComments({ root, tab }: { root: RefObject<HTMLDivElement | null>; tab: string }) {
  const { button, style } = useTextComments(root, tab);
  return <>{style}{button}</>;
}

function QuickNext({ onClick }: { onClick: () => void }) {
  return <div className="mt-8 flex flex-wrap items-center gap-4 rounded-card bg-lime-soft p-4"><div className="min-w-0 flex-1 basis-72"><p className="font-semibold">Want the full picture?</p><p>A full test has more visitors, grades for five areas, replays, groups and technical checks.</p></div><Button kind="primary" icon="play" onClick={onClick}>Set up a full test</Button></div>;
}
function InFolder({ info, onClose }: { info: Stored; onClose: () => void }) {
  const { team } = useApp(), { data: folders } = useData("folders.list", { team }), [folder, setFolder] = useState(info.folder ?? ""), [sent, setSent] = useState<number | null>(null), { busy, error, act } = useAct(), here = folders?.find((f) => f.id === folder), to = here?.clients.filter((c) => !c.stopped) ?? [];
  return (
    <Sheet open title="Folder and email" onClose={onClose} footer={<Button kind="primary" onClick={onClose}>Done</Button>}>
      {!folders ? <Waiting text="Loading folders" /> : !folders.length ? <p>Folders keep each client’s reports together and can email them. <ButtonLinkText href="/app/folders">Make a folder</ButtonLinkText></p> : <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-4">Folder<Select label="Folder" value={here ? folder : ""} disabled={busy} options={["", ...folders.map((f) => f.id)]} title={(id) => folders.find((f) => f.id === id)?.name ?? "No folder"} onChange={(id) => { setFolder(id); setSent(null); void act(async () => { await call("runs.file", { team, uuid: info.uuid, folder: id || null }); refresh("runs.list"); }); }} /></div>
        {here && (to.length ? <div className="flex flex-wrap items-center justify-between gap-3"><p className="min-w-0 flex-1 break-words text-fg-2">{sent ? `Sent to ${plural(sent, "address", "addresses")}.` : `Emails a link to ${to.map((c) => c.email).join(", ")}. Anyone with the link can read the report.`}</p><Button icon="envelope" disabled={busy || sent !== null} onClick={() => void act(async () => { setSent(await call("folders.sendReport", { team, uuid: info.uuid })); refresh("shares.of"); })}>{busy ? "Sending…" : sent !== null ? "Sent" : "Email report"}</Button></div> : <p className="text-fg-2">Nobody in this folder gets emails yet. <ButtonLinkText href="/app/folders">Add an address</ButtonLinkText></p>)}
        {error && <Notice text={error} />}
      </div>}
    </Sheet>
  );
}

function Share({ uuid, onClose }: { uuid: string; onClose: () => void }) {
  const { team } = useApp(), { data } = useData("shares.of", { team, uuid }), { data: t } = useData("teams.get", { team }), { busy, error, act } = useAct();
  const link = data ? (data.host ? `https://${data.host}/${data.share}` : `${location.origin}/r/${data.share}`) : null;
  return (
    <Sheet open title="Share this report" onClose={onClose} footer={<Button kind="primary" onClick={onClose}>Done</Button>}>
      <div className="flex flex-col gap-4">
        {data === undefined ? <Waiting text="Looking for the link" /> : <div className="flex items-center justify-between gap-4"><div><p>Anyone with the link</p><p className="text-meta text-fg-2">They see the report, without its cost or your team.</p></div><Switch label="Share with a link" disabled={busy} on={Boolean(data)} onChange={(on) => void act(async () => { await call(on ? "shares.create" : "shares.remove", { team, uuid }); refresh("shares.of"); })} /></div>}
        {link && <div className="flex gap-2"><Field label="Link" value={link} onChange={() => {}} readOnly onFocus={(e) => e.currentTarget.select()} /><Copy text={link} label="Copy link" kind="primary" /></div>}
        {data && <ShareParts key={data.share} uuid={uuid} parts={data.parts} />}
        {error && <Notice text={error} />}
        <p className="text-meta text-fg-2">{t?.branding?.on ? `The page carries the ${t.branding.company} branding.` : "You can put your own logo and address on shared reports."} <ButtonLinkText href="/app/settings/branding">Branding</ButtonLinkText></p>
      </div>
    </Sheet>
  );
}
export const ButtonLinkText = ({ href, children }: { href: string; children: ReactNode }) => <a href={href} className={textLink}>{children}</a>;

export function Section({ heading, note, children }: { heading: string; note?: string; children: ReactNode }) {
  return <section className="flex min-w-0 flex-col gap-3"><div><h2 className="text-section-title">{heading}</h2>{note && <p className="text-meta text-fg-2">{note}</p>}</div>{children}</section>;
}
export function Point({ icon, color = "text-fg-3", head, children }: { icon: IconName; color?: string; head?: string; children: ReactNode }) {
  return <li className="flex items-start gap-2.5"><Icon name={icon} size={14} className={cx("mt-0.5", color)} /><div>{head && <p className="font-semibold">{head}</p>}<p className={head && "text-fg-2"}>{children}</p></div></li>;
}
const look = colorsOn(".rf") + figureCss;
/** Charts the engine draws as text. Everything from the test is escaped there. */
export const Chart = ({ html }: { html: string }) => <><style>{look}</style><div dangerouslySetInnerHTML={{ __html: html }} /></>;
/** The same charts a shared report shows. Their marks and findings open the tab that explains them. */
function Overview({ run, id: uuid, go }: { run: Run; id: string; go: Go }) {
  const { team } = useApp(), html = useMemo(() => overview(run, (id) => faceUrl(id), (name) => `/api/images/${uuid}/${name}?team=${team}`), [run, uuid, team]);
  if (!run.analysis || (!scorecard(run) && !run.setup.condition)) return null;
  return (
    <div onClick={(e) => {
      const id = (e.target as HTMLElement).closest("a[href^='#']")?.getAttribute("href")?.slice(1);
      if (!id) return;
      e.preventDefault();
      const step = /^(V\d+)-(\d+)$/.exec(id);
      if (step) go("visitors", step[1], Number(step[2]) - 1); else { go("findings"); requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView()); }
    }}>
      <Chart html={html} />
    </div>
  );
}

function Findings({ run, id, go }: { run: Run; id: string; go: Go }) {
  const all = run.analysis?.findings ?? [];
  useEffect(() => { if (location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView(); }, []); // a link from the Problems page
  if (!all.length) return <><Empty icon="circle-check" title="No problems stood out" text="Visitors got around without trouble." /><Unsure run={run} /></>;
  return <div className="flex flex-col gap-3"><p className="text-fg-2">{all.length === 1 ? "One problem." : `${all.length} problems, worst first.`} A problem only one visitor hit can still be real.</p>{all.map((f) => <FindingCard key={f.id} run={run} id={id} finding={f} go={go} />)}<Unsure run={run} /></div>;
}
/** Findings a second look at the screens couldn't confirm. */
function Unsure({ run }: { run: Run }) {
  const all = run.analysis?.unsure ?? [];
  return all.length > 0 && <div className="pt-5"><Section heading="Check with people" note="These were written down, but a second look at the screens couldn’t confirm them. They may still be true."><ul className="flex flex-col gap-3">{all.map((f) => <Point key={f.id} icon="circle-question" head={f.title}>{f.shownWhy || f.detail}</Point>)}</ul></Section></div>;
}
function Why({ run, finding: f }: { run: Run; finding: Finding }) {
  const w = why(run, f);
  return <p className="text-meta text-fg-2"><span className="font-semibold text-fg">Why it ranks here</span> {w.points.join(" ")} {w.confidence}{f.shown === "yes" ? " A second look at the screens agreed." : f.shown === "partly" ? ` A second look agreed in part${f.shownWhy ? `: ${f.shownWhy}` : "."}` : ""}</p>;
}
/** The answer to a retest, before everything else the visitors found. */
function Retested({ run, info }: { run: Run; info: Stored }) {
  const { team } = useApp(), { data } = useData("problems.list", { team, host: info.host }), p = data?.find((x) => x.key === info.retest), seen = run.analysis?.findings.find((f) => f.problem === info.retest), check = p?.measured && p.state === "fixed" && p.how === "measured";
  const [icon, box, head, text]: [IconName, string, string, string] = seen ? ["triangle-exclamation", "bg-amber-soft", "The problem is still there", `${seen.visitors.length} of ${plural(completed(run).length, "visitor")} hit it again.`]
    : check ? ["circle-check", "bg-lime-soft", "The problem is fixed", "climbOS measured it, and no visitor hit it this time."]
    : ["circle-question", "bg-surface-2", "No visitor saw the problem this time", `${plural(completed(run).length, "visitor")} isn’t proof that it’s gone. If you fixed it, mark it as fixed on the Problems page.`];
  return <div className={cx("mb-8 flex items-start gap-3 rounded-card p-4", box)}><Icon name={icon} size={18} className="mt-0.5" /><div className="min-w-0"><p className="font-semibold">{head}</p><p>{p ? `“${p.title}” ` : ""}{text}</p></div><ButtonLink size="small" href="/app/problems" className="ml-auto">Problems</ButtonLink></div>;
}
function FindingCard({ run, id, finding: f, go }: { run: Run; id: string; finding: Finding; go: Go }) {
  const evidence = f.evidence.flatMap((e) => { const visit = run.visits.find((v) => v.id === e.visitor), step = visit?.steps[e.step]; return visit && step ? [{ visit, step }] : []; }), first = evidence[0], look = severity[f.severity];
  return (
    <article id={f.id} className="flex flex-wrap items-start gap-4.5 rounded-card border border-line-2 p-4">
      <div className="flex min-w-0 flex-1 basis-80 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2"><Tag text={title("severity", f.severity)} icon={look.icon} tone={look.tone} /><span className="text-meta text-fg-2">{title("finding", f.area)} · {f.visitors.length} of {plural(completed(run).length, "visitor")}</span><CommentButton anchor={{ kind: "finding", key: f.id }} className="ml-auto" /></div>
        <h2 className="text-title">{f.title}</h2><p className="text-fg-2">{f.detail}</p><Why run={run} finding={f} />
        <div className="py-0.5"><p className="font-semibold">Fix ({f.effort} effort)</p><p>{f.recommendation}</p><Fix run={run} id={id} finding={f} /><Follow run={run} id={id} finding={f} /></div>
        {evidence.map((e, n) => <button key={n} type="button" onClick={() => go("visitors", e.visit.id, e.step.index)} className="flex items-start gap-2 rounded-chip text-left hover:bg-hover"><Badge person={e.visit.persona} size={24} /><span>{e.step.act.comment} <span className="text-fg-2">{e.visit.persona.name}, {e.visit.persona.age}</span></span></button>)}
      </div>
      {first && <button type="button" aria-label="See this step" onClick={() => go("visitors", first.visit.id, first.step.index)} className={first.visit.device === "phone" ? "w-28" : "w-60"}><StepPicture run={id} visit={first.visit} step={first.step} className="rounded-control border border-line-2" /></button>}
    </article>
  );
}

/** A visit in the replay. In a combined report it comes from one audience's test, under a key that doesn't repeat. */
export type Entry = { key: string; uuid: string; visit: Visit; audience?: { name: string; color: string } };
export function Replay({ run, id, visitor, step, go, entries }: { run?: Run; id?: string; visitor: string | null; step: number; go: Go; entries?: Entry[] }) {
  const visits = useMemo<Entry[]>(() => (entries ?? run!.visits.map((x) => ({ key: x.id, uuid: id!, visit: x }))).filter((e) => e.visit.steps.length), [entries, run, id]);
  const e = visits.find((x) => x.key === visitor) ?? visits[0], v = e?.visit, list = useRef<HTMLUListElement>(null);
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
  const s = v.steps[i]!, sad = isNegative(s.act.mood), uuid = e.uuid;
  return (
    <div className="flex min-h-0 flex-1 max-md:flex-col">
      <ul ref={list} className="flex shrink-0 gap-0.5 overflow-auto border-line-2 bg-surface-2 p-3 max-md:border-b md:w-54 md:flex-col md:border-r">
        {visits.map(({ key, visit: x, audience }) => <li key={key} className="shrink-0"><button type="button" aria-current={x === v || undefined} onClick={() => go("visitors", key, 0)} className={cx("flex min-h-11 w-full items-center gap-2 rounded-control px-2 py-1 text-left", x === v ? "bg-press" : "hover:bg-hover")}><Badge person={x.persona} size={30} /><span className="flex min-w-0 flex-1 flex-col"><span className={cx("w-full truncate", x === v && "font-medium")}>{x.persona.name}, {x.persona.age}</span>{audience && <span className="flex w-full items-center gap-1.5 truncate text-caption text-fg-2"><span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: audience.color }} />{audience.name}</span>}<span className={cx("w-full truncate text-caption font-normal", isFriction(x.leaveReason) ? "text-amber" : "text-fg-2")}>{isComplete(x) ? title("leave", x.leaveReason) : "Didn’t finish"}</span></span>{!entries && counts.get(x.id) ? <span className="flex items-center gap-1 text-caption tabular-nums text-sage" title={plural(counts.get(x.id)!, "open thread")}><Icon name="message" size={10} />{counts.get(x.id)}</span> : null}</button></li>)}
      </ul>
      <div className="relative min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-[808px] flex-col gap-3.5 p-gutter">
          <div className="flex items-start gap-3.5"><Badge person={v.persona} size={56} /><div className="min-w-0"><h2 className="text-title">{v.persona.name}</h2><p className="text-fg-2">{e.audience ? `${e.audience.name} · ` : ""}{summary(v.persona)} · {title("device", v.device)}{v.persona.need !== "none" && ` · ${title("need", v.persona.need)}`}</p>{v.situation && <p className="pt-1 text-fg-2">{v.situation}</p>}</div></div>
          <StepPicture run={uuid} visit={v} step={s} className={cx("mx-auto rounded-control border border-line-3", v.device === "phone" ? "h-115" : "w-full max-w-[672px]")} />
          {marks.length > 0 && <StepMarks marks={marks} count={v.steps.length} at={i} pick={(n) => go("visitors", e.key, n)} />}
          <div className="flex items-center gap-2.5">
            <IconButton name="chevron-left" title="Previous step (←)" disabled={i === 0} onClick={() => go("visitors", e.key, i - 1)} />
            <Slider label="Step" value={i} max={v.steps.length - 1} disabled={v.steps.length < 2} valueText={`${i + 1} of ${v.steps.length}`} onChange={(n) => go("visitors", e.key, n)} className="flex-1" />
            <IconButton name="chevron-right" title="Next step (→)" disabled={i === v.steps.length - 1} onClick={() => go("visitors", e.key, i + 1)} />
            <span className="min-w-14 text-right tabular-nums text-fg-2">{i + 1} of {v.steps.length}</span>
          </div>
          <div className="flex flex-col gap-2 rounded-card border border-line-2 p-4">
            <div className="flex items-start justify-between gap-3"><p className="min-w-0 break-words font-semibold">{describe(s.act)}</p><div className="flex shrink-0 items-center gap-1"><CommentButton anchor={{ kind: "step", visit: v.id, step: i }} /><Tag text={title("mood", s.act.mood)} icon={moodIcon[s.act.mood]} tone={sad ? "amber" : "gray"} /></div></div>
            <p>“{s.act.comment}”</p>
            {s.act.own_words && <p dir="auto" className="text-fg-2">{s.act.own_words}</p>}
            {s.act.issue && <p className="flex gap-2 text-amber"><Icon name="circle-exclamation" size={14} className="mt-0.5" />{s.act.issue}</p>}
            {s.nothingHappened && <p className="flex gap-2 text-fg-2"><Icon name="arrow-pointer" size={14} className="mt-0.5" />Nothing seemed to happen.</p>}
            {s.stoppedAt && <p className="flex gap-2 text-fg-2"><Icon name="hand" size={14} className="mt-0.5" />climbOS stopped “{s.stoppedAt}” before anything was sent.</p>}
            <p className="truncate text-meta text-fg-3">{s.url}</p>
          </div>
          <Answers visit={v} />
          <Ask key={e.key} id={uuid} visit={v} />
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
            className={cx("absolute top-0 grid size-4 -translate-x-1/2 place-items-center rounded-full", n === at ? "bg-sage text-white" : open ? "bg-lime-soft text-sage hover:bg-lime" : "bg-surface-2 text-fg-3")}><Icon name="message" size={8} /></button>
        </Tip>
      ); })}
    </div>
  );
}
function Answers({ visit: v }: { visit: Visit }) {
  const a = v.interview;
  if (!a) return null;
  const rows: [string, string][] = [["What the site is for", a.purpose], ["Ratings", `Clarity ${a.clarity} · Ease ${a.ease} · Trust ${a.trust} · Would return ${a.would_return}, out of 5`], ["Would act", title("intent", a.intent)], ["Best", a.best], ["Worst", a.worst], ["Trust", a.trust_reason], ["Confusing words", a.confusing_words.join(", ")], ["Would change", a.one_change], ["Left", title("leave", v.leaveReason)]];
  return <div className="pt-2"><Section heading="After the visit"><dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">{rows.filter(([, x]) => x).map(([k, x]) => <div key={k} className="contents"><dt className="text-fg-2">{k}</dt><dd>{x}</dd></div>)}</dl></Section></div>;
}

const head = "border-b border-line-2 pb-2 text-meta font-medium text-fg-2";
const groupName = (k: GroupKind) => (k === "audience" ? "Audience" : title("group", k));
/** In a combined report `kinds` starts with "audience", and `named` keeps the audiences in their order. */
export function Groups({ run, kinds = groupKinds, named }: { run: Run; kinds?: GroupKind[]; named?: string[] }) {
  const [kind, setKind] = useState<GroupKind>(kinds[0]!), rows = groupRows(kind, run, kind === "audience" ? named : undefined), notes = run.analysis?.groupNotes ?? [];
  return (
    <div className="flex flex-col gap-5">
      {notes.length > 0 && <Section heading="Differences that stood out"><ul className="flex flex-col gap-2">{notes.map((n) => <Point key={n} icon="arrow-right-arrow-left">{n}</Point>)}</ul></Section>}
      <div className="flex items-center gap-2.5"><span className="text-fg-2">Compare by</span><Select label="Compare by" value={kind} options={kinds} title={groupName} onChange={setKind} /></div>
      <div className="overflow-x-auto rounded-card border border-line-2 p-4"><table className="w-full tabular-nums"><thead><tr><th className={cx(head, "text-left")}>{groupName(kind)}</th>{["Visitors", "Understood", "Problem exits", "Clarity", "Ease", "Trust"].map((h) => <th key={h} className={cx(head, "pl-4.5 text-right")}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((r) => <tr key={r.name} className={cx("[&>td]:pt-2", isSmall(r) && "text-fg-2")}><td>{r.name}</td>{[r.count, r.understood, r.friction, one(r.clarity), one(r.ease), one(r.trust)].map((v, n) => <td key={n} className="text-right">{v}</td>)}</tr>)}</tbody></table></div>
      <div className="flex flex-col gap-1 text-meta text-fg-2"><p>Ratings are out of 5. Problem exits are visitors who left because something was hard, slow or broken.</p>{rows.some(isSmall) && <p>Gray rows have one or two visitors. They describe those individuals, not a group.</p>}{needsCaution(kind) && <p>Read this one with care: differences here can come from the AI model’s assumptions about people.</p>}</div>
    </div>
  );
}

const results: Record<Check["result"], [IconName, string, string]> = { pass: ["circle-check", "text-sage", "Pass"], warning: ["circle-exclamation", "text-amber", "Could be better"], fail: ["circle-xmark", "text-red", "Problem"], notChecked: ["circle-minus", "text-fg-3", "Not checked"] };
export function Technical({ run, place, uuid }: { run: Run; place: string; /** Shows the site's check history. */ uuid?: string }) {
  const a = run.audit, score = a ? technical(a) : null;
  if (!a) return <Empty icon="circle-minus" title="No technical checks" />;
  return (
    <div className="flex flex-col gap-6">
      <p className="text-fg-2">Measured by climbOS on {plural(a.pages.length, "page")} with Safari’s engine, from {place === "mac" ? "a Mac" : "a server in the United States"}.{score !== null && ` Technical score: ${whole(score)} of 100. Only the accessibility checks count toward the grade.`}</p>
      <div className="rounded-card border border-line-2 p-4"><Chart html={`<div class=rf>${squares(run)}</div>`} /></div>
      {ids<CheckArea>("check").map((area) => { const checks = a.checks.filter((c) => c.area === area); return checks.length > 0 && <Card key={area} title={title("check", area)}>{checks.map((c) => { const [icon, color, word] = results[c.result]; return <Pad key={c.id} className="flex items-start gap-2.5"><Icon name={icon} label={word} className={cx("mt-0.5", color)} /><div className="min-w-0"><p className="font-semibold">{c.title}{c.weight === 0 && <span className="font-normal text-fg-3"> · Not graded</span>}</p><p className="text-fg-2">{c.detail}</p>{c.examples.length > 0 && <details className="group pt-1"><summary className="flex w-fit list-none items-center gap-1.5 rounded-tiny text-sage [&::-webkit-details-marker]:hidden"><Icon name="chevron-right" size={9} className="transition-transform group-open:rotate-90" />Examples</summary><ul className="flex flex-col gap-1 pt-1 text-meta text-fg-2">{c.examples.map((x) => <li key={x} className="line-clamp-3 break-all">{x}</li>)}</ul></details>}</div></Pad>; })}</Card>; })}
      <TechnicalExtra run={run} uuid={uuid} />
    </div>
  );
}

function Compare({ run, info, testAgain }: { run: Run; info: Stored; testAgain: () => void }) {
  const { team } = useApp(), { data: runs } = useData("runs.list", { team, limit: 200 }), before = runs && earlierOf(info, runs);
  const { data, error } = useData("runs.get", before ? { team, uuid: before.uuid } : null);
  if (error) return <Notice text={error.message} />;
  if (!runs || (before && !data)) return <Waiting text="Finding the last test of this website" />;
  const previous = data ? { ...(JSON.parse(data.body) as Run), visits: everyVisit((JSON.parse(data.body) as Run).setup, data.visits.map((v) => JSON.parse(v.body) as Visit)) } : null, c = previous && compare(run, previous);
  if (!c) return <Empty icon="arrow-right-arrow-left" title="Nothing to compare yet" text="Fix something, then test this website again with the same visitors."><Button kind="primary" onClick={testAgain}>Test again</Button></Empty>;
  const list = (heading: string, items: string[], icon: IconName, color: string) => items.length > 0 && <Section heading={heading}><ul className="flex flex-col gap-2">{items.map((t) => <Point key={t} icon={icon} color={color}>{t}</Point>)}</ul></Section>;
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col items-start gap-1.5"><h2 className="text-title">Since {when(c.previousDate)}</h2><p className="text-fg-2">{c.differences.length ? `Not like for like: this test had ${new Intl.ListFormat("en").format(c.differences)}.` : `Same visitors and settings. AI models don’t behave identically twice, so changes of up to ${NOISE} points are within normal variation.`}</p><ButtonLink kind="ghost" size="small" href={`/app/tests/${before!.uuid}`} className="-ml-2.5 !text-sage">Open the earlier report</ButtonLink></div>
      <div className="rounded-card border border-line-2 p-4"><Chart html={`<div class=rf>${changes(run, previous!)}</div>`} /></div>
      {list("Not seen this time", c.gone, "circle-check", "text-sage")}{list("Still there", c.still, "circle-exclamation", "text-amber")}
    </div>
  );
}
