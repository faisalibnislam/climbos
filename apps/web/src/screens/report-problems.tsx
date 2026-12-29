"use client";
// The Problems tab of a report, laid out like a mail app: every problem in a list, and the chosen one with its fix and its proof beside it.
import { useEffect, useMemo, useState } from "react";
import { byParts, completed, countedIn, FAULTS, hintFor, inParts, lookedAt, partName, partsOf, reportWords, title, unmet, unsureNote, why, toldFaults, type Check, type DeadLink, type Finding, type Run, type Severity } from "@climbos/engine";
import { useData } from "@/lib/call";
import { filedAs } from "@/lib/called";
import { findingsCsv, groupFindings, type By } from "@/lib/findings";
import { plural } from "@/lib/format";
import { useRunHost, wordsOf } from "@/lib/test-types";
import { Button, Copy, cx, Empty, Icon, IconButton, type IconName, Menu, PADDED_FRAME, Tag } from "@/ui/kit";
import { letterAsked, LetterRow, LetterTitle, Mail } from "@/ui/mail";
import { Fix } from "./after";
import { useApp } from "./app";
import { CommentButton } from "./comments";
import { FixAgainButton } from "./fix-again";
import { usePref } from "./project-bits";
import { Follow, severity } from "./problems";
import { TabCharts, Unsure, type Go } from "./report";
import { Board, saveCsv } from "./report-findings-extra";
import { FixWhere } from "./report-technical-extra";
import { SeenFor, SeenNote } from "./seen-tag";
import { StepPicture } from "./test";
import { UsefulVote } from "./useful-vote";
import { Badge } from "./badge";

function Why({ run, finding: f }: { run: Run; finding: Finding }) {
  const w = why(run, f);
  return <p className="text-meta text-fg-2"><span className="font-semibold text-fg">Why it ranks here</span> {w.points.join(" ")} {w.confidence}{f.shown === "yes" ? ` A second look at ${lookedAt(run)} agreed.` : f.shown === "partly" ? ` A second look agreed in part${f.shownWhy ? `: ${f.shownWhy}` : "."}` : ""}</p>;
}
/** What happened: the detail, who said what, and the screen it happened on. The Problems page shows the same, from the report that saw it last. */
export function Happened({ run, id, finding: f, onStep }: { run: Run; id: string; finding: Finding; /** Opens one step of a visit. */ onStep: (visitor: string, step: number) => void }) {
  const evidence = f.evidence.flatMap((e) => { const visit = run.visits.find((v) => v.id === e.visitor), step = visit?.steps[e.step]; return visit && step ? [{ visit, step, words: e.words ?? step.act.comment }] : []; }), first = evidence.find((e) => e.step.part === undefined || e.step.screenshot), quotes = f.evidence.flatMap((e) => e.quote ?? []), phone = first?.visit.device === "phone";
  return (
    <section className="flex flex-col gap-2.5"><h3 className="font-semibold">What happened</h3>
      <div className="flex flex-col gap-4 @min-[560px]/read:flex-row @min-[560px]/read:items-start @min-[560px]/read:gap-6">
        <div className="flex min-w-0 flex-1 flex-col gap-3"><p className="text-pretty">{f.detail}</p>
          {evidence.map((e, n) => <button key={n} type="button" onClick={() => onStep(e.visit.id, e.step.index)} className="-mx-2 flex items-start gap-2.5 rounded-control px-2 py-1 text-left hover:bg-hover"><Badge person={e.visit.persona} size={28} /><span className="min-w-0 break-words">{e.words} <span className="block text-meta text-fg-2">{e.visit.persona.name}, {e.visit.persona.age}{e.step.part ? `, at “${partName(e.step)}”` : ""}</span></span></button>)}
          {quotes.map((q) => <p key={q} dir="auto" className="text-fg-2">In the {reportWords(run).thing}: “{q}”</p>)}
          {f.evidence.flatMap((e) => e.on ?? []).map((on) => <p key={on} dir="auto" className="text-fg-2">What was on: {on}</p>)}
        </div>
        {first && <button type="button" aria-label="See this step" onClick={() => onStep(first.visit.id, first.step.index)} className={cx("shrink-0", phone ? "w-32" : "w-full max-w-80 @min-[560px]/read:w-60")}><StepPicture run={id} visit={first.visit} step={first.step} className="rounded-control border border-line-2" /></button>}
      </div>
    </section>
  );
}
/** One problem with its proof: how to fix it first, then what happened and who said what. */
function Detail({ run, id, finding: f, go }: { run: Run; id: string; finding: Finding; go: Go }) {
  const look = severity[f.severity], places = partsOf(run, f);
  return (
    <article className="flex min-w-0 flex-col gap-6">
      <header className="flex flex-col gap-2">
        <LetterTitle>{f.title}</LetterTitle>
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5"><Tag text={title("severity", f.severity)} icon={look.icon} tone={look.tone} /><SeenFor run={run} finding={f} /><span className="text-fg-2">{title("finding", f.area)} · {f.visitors.length} of {plural(completed(run).length, wordsOf(run.setup).one)}{places.length > 0 && ` · In ${inParts(places)}`}</span></div>
      </header>
      <section className="flex flex-col gap-3 rounded-card bg-lime-soft p-4"><div><h3 className="font-semibold">How to fix it <span className="font-normal text-fg-2">({f.effort} effort)</span></h3><p className="mt-1 text-pretty">{f.recommendation}</p></div><div className="flex flex-wrap items-start gap-2"><Copy text={`${f.title}\n\n${f.recommendation}`} label="Copy the fix" kind="primary" /><FixAgainButton run={{ ...run, status: "finished" }} uuid={id} finding={f} /></div><Fix run={run} id={id} finding={f} /></section>
      <Happened run={run} id={id} finding={f} onStep={(v, n) => go("visitors", v, n, true)} />
      <Follow run={run} id={id} finding={f} />
      <div className="border-t border-line-2 pt-4"><Why run={run} finding={f} /></div>
    </article>
  );
}

const RANKS: Severity[] = ["critical", "high", "medium", "low"], BY: Record<By, string> = { rank: "Worst first", page: "By page", area: "By area", severity: "By severity" };
const PART: Record<string, IconName> = { "what-stops-people-buying": "hand", "promised-and-found": "code-compare" };
/** What can be chosen in the list: a problem, one that couldn't be confirmed, or a chart about what holds people back. */
type Entry = { id: string; finding?: Finding; unsure?: boolean; check?: Check; name: string };
const DEAD = "dead-links";
const deadTitle = (n: number) => (n === 1 ? "1 link leads nowhere" : `${n} links lead nowhere`);
/** Links the study tried itself. They are here whether or not a visitor pressed one. */
export function DeadLinks({ links }: { links: DeadLink[] }) {
  return (
    <article className="flex max-w-[72ch] flex-col gap-4"><LetterTitle>{deadTitle(links.length)}</LetterTitle>
      <p className="text-fg-2">climbOS opened the links on your pages. {links.length === 1 ? "This one answers" : "These answer"} with an error, so anyone who presses {links.length === 1 ? "it" : "one"} is stuck there.</p>
      <ul className="divide-y divide-line-2 rounded-card border border-line-2 bg-surface">{links.map((l) => <li key={l.url} className="flex flex-col gap-0.5 px-4 py-3"><span className="break-words font-medium">{l.text ? `“${l.text}”` : "A link without words"}</span><a href={l.url} target="_blank" rel="noopener noreferrer nofollow" className="break-all text-meta text-fg-2 underline underline-offset-2 hover:text-fg">{l.url}</a><span className="text-meta text-fg-2">Error {l.status}{l.count > 1 ? `, in ${l.count} places` : ""}</span></li>)}</ul>
    </article>
  );
}
const faultName = (c: Check) => FAULTS[c.id] ?? c.title;
/** A small fault climbOS measured itself, such as a picture that doesn't load. Here whether or not a visitor said a word about it. */
export function Fault({ check: c }: { check: Check }) {
  const hint = hintFor(c);
  return (
    <article className="flex max-w-[72ch] flex-col gap-4"><LetterTitle>{faultName(c)}</LetterTitle>
      <p className="text-pretty">{c.detail}</p>
      {(c.places?.length ?? 0) > 0 && c.examples.length > 0 && <ul className="flex flex-col gap-1 text-fg-2">{c.examples.slice(0, 6).map((x) => <li key={x} className="break-words">{x}</li>)}</ul>}
      {hint && <div className="flex flex-col gap-1"><h3 className="font-semibold">What to change</h3><p className="text-fg-2">{hint.fix}</p></div>}
      <FixWhere check={c} />
      <p className="text-meta text-fg-2">Measured by climbOS. It doesn’t count toward the grade.</p>
    </article>
  );
}
export const inkOf = { red: "text-red", amber: "text-amber", gray: "text-fg-2" } as const;
/** The charts of this tab by name, from the engine's own headings. */
const partsIn = (html: string) => [...html.matchAll(/<section id="([\w-]+)"[^>]*><h2>(.*?)<\/h2>/g)].map((m) => ({ id: m[1]!, name: m[2]!.replace(/<[^>]+>/g, "") }));

export function ProblemsTab({ run, id, html, go }: { run: Run; id: string; /** What stops people buying, and what was promised and found. */ html: string; go: Go }) {
  const all = useMemo(() => run.analysis?.findings ?? [], [run]), unsure = useMemo(() => run.analysis?.unsure ?? [], [run]), charts = useMemo(() => partsIn(html), [html]), n = completed(run).length, w = wordsOf(run.setup), failed = run.audit?.checks.filter((c) => c.result === "fail").length ?? 0, dead = run.audit?.dead ?? [], faults = useMemo(() => toldFaults(run.audit?.checks ?? [], (run.analysis?.findings ?? []).map((f) => f.check)), [run]);
  const [by, setBy] = usePref<By>("climbos.findings.by", "rank"), [only, setOnly] = useState<Severity | null>(null), [board, setBoard] = useState(false);
  const { team } = useApp(), host = useRunHost(run), { data: problems } = useData("problems.list", host ? { team, host } : null), { data: t } = useData("teams.get", { team });
  const groups = useMemo(() => groupFindings(run, all.filter((f) => !only || f.severity === only), by), [run, all, only, by]), levels = RANKS.filter((s) => all.some((f) => f.severity === s));
  const entries: Entry[] = [...groups.flatMap((g) => g.findings.map((f) => ({ id: f.id, finding: f, name: f.title }))), ...unsure.map((f) => ({ id: f.id, finding: f, unsure: true, name: f.title })), ...faults.map((c) => ({ id: `check-${c.id}`, check: c, name: faultName(c) })), ...(dead.length ? [{ id: DEAD, name: deadTitle(dead.length) }] : []), ...charts];
  const found = entries.filter((e) => e.finding && !e.unsure).length;
  // A link to a problem leaves the board, and a filter that would hide it.
  useEffect(() => { const hear = () => { const f = letterAsked(); if (f) { setBoard(false); setOnly((o) => (o && all.find((x) => x.id === f)?.severity !== o ? null : o)); } }; addEventListener("hashchange", hear); return () => removeEventListener("hashchange", hear); }, [all]);
  const csv = () => saveCsv(`${run.setup.subject ? filedAs({ host: host ?? "" }, run.setup.subject) : host ?? "Report"} findings.csv`, findingsCsv(run, id, all, problems ?? [], t?.people ?? [], location.origin));

  if (!all.length) return (
    <div data-report data-selectable className="relative min-h-0 flex-1 overflow-y-auto"><div className={cx("mx-auto flex w-full flex-col gap-8 pb-28 pt-6", PADDED_FRAME)}><SeenNote run={run} />
      {unmet(run) ? <Empty icon="circle-question" title="Nobody opened your website" text="So there is nothing to go by here. Why they went elsewhere is under Summary." /> : <Empty icon="circle-check" title="No problems stood out" text={`${w.Many} ${countedIn(run) ? "had no trouble with it" : `got ${byParts(run) ? "through it" : "around"} without trouble`}.`} />}
      {dead.length > 0 && <DeadLinks links={dead} />}{faults.map((c) => <Fault key={c.id} check={c} />)}<Unsure run={run} id={id} />{html && <TabCharts html={html} />}
    </div></div>
  );
  if (board) return (
    <div data-report data-selectable className="relative min-h-0 flex-1 overflow-y-auto"><div className={cx("mx-auto flex w-full flex-col gap-4 pb-28 pt-4", PADDED_FRAME)}>
      <Button kind="ghost" icon="chevron-left" className="-ml-3 self-start" onClick={() => setBoard(false)}>Back to the list</Button>
      <Board run={run} all={all} open={(f) => { history.replaceState(null, "", `${location.pathname}${location.search}#${encodeURIComponent(f.id)}`); setBoard(false); setOnly(null); }} />
    </div></div>
  );

  return (
    <Mail label="Problems" entries={entries} where={(e, at) => (at < found ? `${at + 1} of ${found}` : e.unsure ? "Check with people" : e.check ? "Measured" : "Also found")}
      tools={(e) => e.finding && <><UsefulVote key={e.id} uuid={id} finding={e.id} />{!e.unsure && <CommentButton anchor={{ kind: "finding", key: e.id }} />}</>}
      head={<>
        <Menu align="start" trigger={<Button kind="ghost" size="small" aria-label={`${only ? title("severity", only) : BY[by]}, order and filter`}>{only ? title("severity", only) : BY[by]}<Icon name="chevron-down" size={9} className="text-fg-3" /></Button>} items={[...(Object.keys(BY) as By[]).map((b) => ({ title: b === "page" && byParts(run) ? "By part" : BY[b], on: by === b, onClick: () => setBy(b) })), ...(levels.length > 1 ? [null, { title: "Every severity", on: !only, onClick: () => setOnly(null) }, ...levels.map((s) => ({ title: `Only ${title("severity", s).toLowerCase()}`, on: only === s, onClick: () => setOnly(s) }))] : [])]} />
        <Menu trigger={<IconButton name="ellipsis" title="More for these problems" kind="ghost" />} items={[{ title: "Impact against effort", icon: "sliders", onClick: () => setBoard(true) }, { title: "Export as CSV", icon: "arrow-up-from-bracket", onClick: csv }]} />
      </>}
      list={(row, heading) => <>
        {groups.map((g) => <section key={g.name || "all"}>{g.name && heading(g.name, g.findings.length)}<ul>{g.findings.map((f) => row({ id: f.id, name: f.title }, <LetterRow fact={<Severe level={f.severity} />} side={`${f.visitors.length} of ${n}`} title={f.title} text={f.detail} />, f.id))}</ul></section>)}
        {unsure.length > 0 && <section>{heading("Check with people", unsure.length)}<ul>{unsure.map((f) => row({ id: f.id, name: f.title }, <><span className="line-clamp-2 break-words font-semibold">{f.title}</span><span className="mt-0.5 line-clamp-2 break-words text-meta text-fg-2">{f.detail}</span></>, f.id))}</ul></section>}
        {faults.length > 0 && <section>{heading("Measured", faults.length)}<ul>{faults.map((c) => row({ id: `check-${c.id}`, name: faultName(c) }, <LetterRow fact={<span className={cx("flex items-center gap-1.5", c.result === "fail" ? "text-red" : "text-amber")}><Icon name={c.result === "fail" ? "circle-xmark" : "circle-exclamation"} size={12} />{c.result === "fail" ? "Problem" : "Could be better"}</span>} side="" title={faultName(c)} text={c.detail} />, `check-${c.id}`))}</ul></section>}
        {(charts.length > 0 || failed > 0 || dead.length > 0) && <section>{heading("Also found")}<ul>
          {dead.length > 0 && row({ id: DEAD, name: deadTitle(dead.length) }, <span className="flex items-center gap-2.5 font-medium"><Icon name="triangle-exclamation" size={14} className="text-fg-2" />{deadTitle(dead.length)}</span>)}
          {charts.map((c) => row(c, <span className="flex items-center gap-2.5 font-medium"><Icon name={PART[c.id] ?? "circle-info"} size={14} className="text-fg-2" /><span dangerouslySetInnerHTML={{ __html: c.name }} /></span>))}
          {failed > 0 && <li><button type="button" onClick={() => { go("grade", undefined, undefined, true); setTimeout(() => document.getElementById("checks")?.scrollIntoView({ block: "start" }), 120); }} className="flex w-full items-center gap-2.5 rounded-control px-2.5 py-2.5 text-left font-medium hover:bg-hover"><Icon name="shield-check" size={14} className="text-fg-2" /><span className="flex-1">{plural(failed, "failed check")}</span><Icon name="arrow-right" size={11} className="text-fg-3" /></button></li>}
        </ul></section>}
      </>}
      foot={<><SeenNote run={run} /><p>A problem only one {w.one} hit can still be real.</p></>}>
      {(e) => e.unsure ? <article className="flex max-w-[72ch] flex-col gap-3"><LetterTitle>{e.finding!.title}</LetterTitle><p className="text-fg-2">{unsureNote(run)}</p><p className="text-pretty">{e.finding!.detail}</p>{e.finding!.shownWhy && <p className="text-meta text-fg-2">{e.finding!.shownWhy}</p>}</article>
        : e.check ? <Fault check={e.check} />
        : e.id === DEAD ? <DeadLinks links={dead} />
        : e.finding ? <div className="max-w-[760px]"><Detail run={run} id={id} finding={e.finding} go={go} /></div>
        : <div className="one-part"><style>{`.one-part .rf>section:not(#${e.id}){display:none}.one-part .rf .rf-block{margin-top:0;padding:0;background:none}`}</style><TabCharts html={html} /></div>}
    </Mail>
  );
}
/** How bad it is, in colour and in words. */
export const Severe = ({ level }: { level: Severity }) => { const s = severity[level] ?? severity.low; return <span className={cx("flex items-center gap-1.5", inkOf[s.tone])}><Icon name={s.icon} size={12} />{title("severity", level)}</span>; };
