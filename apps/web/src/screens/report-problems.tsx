"use client";
// The Problems tab, laid out like a mail app: a list on the left, a line, and what is chosen on the right, each scrolling by itself. Where both don't fit, the list comes first and a problem opens over it, with a way back.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { byParts, completed, countedIn, inParts, lookedAt, partName, partsOf, reportWords, title, unmet, unsureNote, why, type Finding, type Run, type Severity } from "@climbos/engine";
import { useData } from "@/lib/call";
import { filedAs } from "@/lib/called";
import { findingsCsv, groupFindings, type By } from "@/lib/findings";
import { plural } from "@/lib/format";
import { useRunHost, wordsOf } from "@/lib/test-types";
import { Button, Copy, cx, Empty, Icon, IconButton, type IconName, Menu, PADDED_FRAME, Tag } from "@/ui/kit";
import { Fix } from "./after";
import { useApp } from "./app";
import { CommentButton } from "./comments";
import { FixAgainButton } from "./fix-again";
import { usePref } from "./project-bits";
import { Follow, severity } from "./problems";
import { TabCharts, Unsure, type Go } from "./report";
import { Board, saveCsv } from "./report-findings-extra";
import { SeenFor, SeenNote } from "./seen-tag";
import { StepPicture } from "./test";
import { UsefulVote } from "./useful-vote";
import { Badge } from "./visitors";

function Why({ run, finding: f }: { run: Run; finding: Finding }) {
  const w = why(run, f);
  return <p className="text-meta text-fg-2"><span className="font-semibold text-fg">Why it ranks here</span> {w.points.join(" ")} {w.confidence}{f.shown === "yes" ? ` A second look at ${lookedAt(run)} agreed.` : f.shown === "partly" ? ` A second look agreed in part${f.shownWhy ? `: ${f.shownWhy}` : "."}` : ""}</p>;
}
/** One problem with its proof: how to fix it first, then what happened and who said what. */
function Detail({ run, id, finding: f, go }: { run: Run; id: string; finding: Finding; go: Go }) {
  const evidence = f.evidence.flatMap((e) => { const visit = run.visits.find((v) => v.id === e.visitor), step = visit?.steps[e.step]; return visit && step ? [{ visit, step, words: e.words ?? step.act.comment }] : []; }), first = evidence.find((e) => e.step.part === undefined || e.step.screenshot), look = severity[f.severity], places = partsOf(run, f), quotes = f.evidence.flatMap((e) => e.quote ?? []), phone = first?.visit.device === "phone";
  return (
    <article className="flex min-w-0 flex-col gap-6">
      <header className="flex flex-col gap-2">
        <h2 tabIndex={-1} className="text-pretty break-words text-[22px] font-semibold leading-7 tracking-[-0.015em] outline-none">{f.title}</h2>
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5"><Tag text={title("severity", f.severity)} icon={look.icon} tone={look.tone} /><SeenFor run={run} finding={f} /><span className="text-fg-2">{title("finding", f.area)} · {f.visitors.length} of {plural(completed(run).length, wordsOf(run.setup).one)}{places.length > 0 && ` · In ${inParts(places)}`}</span></div>
      </header>
      <section className="flex flex-col gap-3 rounded-card bg-lime-soft p-4"><div><h3 className="font-semibold">How to fix it <span className="font-normal text-fg-2">({f.effort} effort)</span></h3><p className="mt-1 text-pretty">{f.recommendation}</p></div><div className="flex flex-wrap items-start gap-2"><Copy text={`${f.title}\n\n${f.recommendation}`} label="Copy the fix" kind="primary" /><FixAgainButton run={{ ...run, status: "finished" }} uuid={id} finding={f} /></div><Fix run={run} id={id} finding={f} /></section>
      <section className="flex flex-col gap-2.5"><h3 className="font-semibold">What happened</h3>
        <div className="flex flex-col gap-4 @min-[560px]/read:flex-row @min-[560px]/read:items-start @min-[560px]/read:gap-6">
          <div className="flex min-w-0 flex-1 flex-col gap-3"><p className="text-pretty">{f.detail}</p>
            {evidence.map((e, n) => <button key={n} type="button" onClick={() => go("visitors", e.visit.id, e.step.index, true)} className="-mx-2 flex items-start gap-2.5 rounded-control px-2 py-1 text-left hover:bg-hover"><Badge person={e.visit.persona} size={28} /><span className="min-w-0 break-words">{e.words} <span className="block text-meta text-fg-2">{e.visit.persona.name}, {e.visit.persona.age}{e.step.part ? `, at “${partName(e.step)}”` : ""}</span></span></button>)}
            {quotes.map((q) => <p key={q} dir="auto" className="text-fg-2">In the {reportWords(run).thing}: “{q}”</p>)}
            {f.evidence.flatMap((e) => e.on ?? []).map((on) => <p key={on} dir="auto" className="text-fg-2">What was on: {on}</p>)}
          </div>
          {first && <button type="button" aria-label="See this step" onClick={() => go("visitors", first.visit.id, first.step.index, true)} className={cx("shrink-0", phone ? "w-32" : "w-full max-w-80 @min-[560px]/read:w-60")}><StepPicture run={id} visit={first.visit} step={first.step} className="rounded-control border border-line-2" /></button>}
        </div>
      </section>
      <Follow run={run} id={id} finding={f} />
      <div className="border-t border-line-2 pt-4"><Why run={run} finding={f} /></div>
    </article>
  );
}

const RANKS: Severity[] = ["critical", "high", "medium", "low"], BY: Record<By, string> = { rank: "Worst first", page: "By page", area: "By area", severity: "By severity" };
const PART: Record<string, IconName> = { "what-stops-people-buying": "hand", "promised-and-found": "code-compare" };
/** What can be chosen in the list: a problem, one that couldn't be confirmed, or a chart about what holds people back. */
type Entry = { id: string; finding?: Finding; unsure?: boolean; name: string };
const inkOf = { red: "text-red", amber: "text-amber", gray: "text-fg-2" } as const;
/** The charts of this tab by name, from the engine's own headings. */
const partsIn = (html: string) => [...html.matchAll(/<section id="([\w-]+)"[^>]*><h2>(.*?)<\/h2>/g)].map((m) => ({ id: m[1]!, name: m[2]!.replace(/<[^>]+>/g, "") }));
const asked = () => (typeof location === "undefined" ? "" : decodeURIComponent(location.hash.slice(1)));
const BESIDE = 740;

export function ProblemsTab({ run, id, html, go }: { run: Run; id: string; /** What stops people buying, and what was promised and found. */ html: string; go: Go }) {
  const all = useMemo(() => run.analysis?.findings ?? [], [run]), unsure = useMemo(() => run.analysis?.unsure ?? [], [run]), charts = useMemo(() => partsIn(html), [html]), n = completed(run).length, w = wordsOf(run.setup), failed = run.audit?.checks.filter((c) => c.result === "fail").length ?? 0;
  const [by, setBy] = usePref<By>("climbos.findings.by", "rank"), [only, setOnly] = useState<Severity | null>(null), [board, setBoard] = useState(false), [picked, setPicked] = useState(asked), [beside, setBeside] = useState(true), box = useRef<HTMLDivElement>(null), rows = useRef<HTMLDivElement>(null), read = useRef<HTMLDivElement>(null);
  const { team } = useApp(), host = useRunHost(run), { data: problems } = useData("problems.list", host ? { team, host } : null), { data: t } = useData("teams.get", { team });
  const groups = useMemo(() => groupFindings(run, all.filter((f) => !only || f.severity === only), by), [run, all, only, by]), levels = RANKS.filter((s) => all.some((f) => f.severity === s));
  const entries: Entry[] = [...groups.flatMap((g) => g.findings.map((f) => ({ id: f.id, finding: f, name: f.title }))), ...unsure.map((f) => ({ id: f.id, finding: f, unsure: true, name: f.title })), ...charts];
  // Beside the list there is always one open. Without room for both, only what someone pressed.
  const chosen = entries.find((e) => e.id === picked) ?? (beside ? entries[0] : undefined), at = chosen ? entries.indexOf(chosen) : -1, found = entries.filter((e) => e.finding && !e.unsure).length;
  useLayoutEffect(() => { const el = box.current; if (!el || typeof ResizeObserver === "undefined") return; const fit = () => { if (el.clientWidth) setBeside(el.clientWidth >= BESIDE); }, seen = new ResizeObserver(fit); fit(); seen.observe(el); return () => seen.disconnect(); }, []);
  // The address says which one is open, so a link, a comment and Back all lead to it.
  useEffect(() => { const hear = () => { const f = asked(); setPicked(f); if (f) { setBoard(false); setOnly((o) => (o && all.find((x) => x.id === f)?.severity !== o ? null : o)); } }; /* A link from another tab writes the address only after this has drawn once. */ if (asked()) hear(); addEventListener("hashchange", hear); return () => removeEventListener("hashchange", hear); }, [all]);
  const open = useCallback((to: string) => { history[beside ? "replaceState" : "pushState"](null, "", `${location.pathname}${location.search}#${encodeURIComponent(to)}`); setPicked(to); read.current?.scrollTo?.({ top: 0 }); if (!beside) requestAnimationFrame(() => read.current?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true })); }, [beside]);
  const back = () => { const was = picked; history.replaceState(null, "", `${location.pathname}${location.search}`); setPicked(""); requestAnimationFrame(() => rows.current?.querySelector<HTMLElement>(`[data-entry="${CSS.escape(was)}"]`)?.focus()); };
  const keys = (e: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key], list = [...(rows.current?.querySelectorAll<HTMLElement>("[data-entry]") ?? [])], here = list.indexOf(document.activeElement as HTMLElement);
    if (here < 0 || e.metaKey || e.ctrlKey || e.altKey || (!step && e.key !== "Home" && e.key !== "End")) return;
    e.preventDefault();
    const next = list[step ? Math.min(list.length - 1, Math.max(0, here + step)) : e.key === "Home" ? 0 : list.length - 1]!;
    next.focus(); next.scrollIntoView?.({ block: "nearest" });
    if (beside) open(next.dataset.entry!);
  };
  const csv = () => saveCsv(`${run.setup.subject ? filedAs({ host: host ?? "" }, run.setup.subject) : host ?? "Report"} findings.csv`, findingsCsv(run, id, all, problems ?? [], t?.people ?? [], location.origin));

  if (!all.length) return (
    <div data-report data-selectable className="relative min-h-0 flex-1 overflow-y-auto"><div className={cx("mx-auto flex w-full flex-col gap-8 pb-28 pt-6", PADDED_FRAME)}><SeenNote run={run} />
      {unmet(run) ? <Empty icon="circle-question" title="Nobody opened your website" text="So there is nothing to go by here. Why they went elsewhere is under Summary." /> : <Empty icon="circle-check" title="No problems stood out" text={`${w.Many} ${countedIn(run) ? "had no trouble with it" : `got ${byParts(run) ? "through it" : "around"} without trouble`}.`} />}
      <Unsure run={run} id={id} />{html && <TabCharts html={html} />}
    </div></div>
  );
  if (board) return (
    <div data-report data-selectable className="relative min-h-0 flex-1 overflow-y-auto"><div className={cx("mx-auto flex w-full flex-col gap-4 pb-28 pt-4", PADDED_FRAME)}>
      <Button kind="ghost" icon="chevron-left" className="-ml-3 self-start" onClick={() => setBoard(false)}>Back to the list</Button>
      <Board run={run} all={all} open={(f) => { setBoard(false); setOnly(null); open(f.id); }} />
    </div></div>
  );

  const row = (e: Entry, inside: ReactNode) => { const on = chosen?.id === e.id; return (
    <li key={e.id} id={e.finding ? e.id : undefined} className="relative after:absolute after:inset-x-2.5 after:bottom-0 after:h-px after:bg-line last:after:hidden">
      <button type="button" data-entry={e.id} aria-current={on ? "true" : undefined} tabIndex={on || (!chosen && e === entries[0]) ? 0 : -1} onClick={() => open(e.id)} className={cx("relative z-[1] block w-full rounded-control px-2.5 py-2.5 text-left outline-offset-[-2px]", on ? "bg-lime-soft" : "hover:bg-hover")}>{inside}</button>
    </li>
  ); };
  const heading = (text: string, count?: number) => <h3 className="flex items-baseline justify-between gap-3 px-2.5 pb-1.5 pt-5 text-meta font-semibold text-fg-2"><span className="min-w-0 truncate">{text}</span>{count !== undefined && <span className="font-normal tabular-nums">{count}</span>}</h3>;
  const list = (
    <nav aria-label="Problems" className={cx("-ml-2.5 flex min-h-0 flex-col", beside ? "w-[350px] shrink-0 border-r border-line-2" : "min-w-0 flex-1 -mr-2.5")}>
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 pr-2">
        <Menu align="start" trigger={<Button kind="ghost" size="small" aria-label="Order and filter">{only ? title("severity", only) : BY[by]}<Icon name="chevron-down" size={9} className="text-fg-3" /></Button>} items={[...(Object.keys(BY) as By[]).map((b) => ({ title: b === "page" && byParts(run) ? "By part" : BY[b], on: by === b, onClick: () => setBy(b) })), ...(levels.length > 1 ? [null, { title: "Every severity", on: !only, onClick: () => setOnly(null) }, ...levels.map((s) => ({ title: `Only ${title("severity", s).toLowerCase()}`, on: only === s, onClick: () => setOnly(s) }))] : [])]} />
        <Menu trigger={<IconButton name="ellipsis" title="More for these problems" kind="ghost" />} items={[{ title: "Impact against effort", icon: "sliders", onClick: () => setBoard(true) }, { title: "Export as CSV", icon: "arrow-up-from-bracket", onClick: csv }]} />
      </div>
      <div ref={rows} onKeyDown={keys} className="min-h-0 flex-1 overflow-y-auto pb-24 pr-2.5">
        {groups.map((g) => <section key={g.name || "all"}>{g.name && heading(g.name, g.findings.length)}<ul>{g.findings.map((f) => { const s = severity[f.severity]; return row({ id: f.id, finding: f, name: f.title }, <>
          <span className="flex items-center justify-between gap-3 text-meta"><span className={cx("flex items-center gap-1.5 font-medium", inkOf[s.tone])}><Icon name={s.icon} size={12} />{title("severity", f.severity)}</span><span className="tabular-nums text-fg-2">{f.visitors.length} of {n}</span></span>
          <span className="mt-0.5 line-clamp-2 break-words font-semibold">{f.title}</span>
          <span className="mt-0.5 line-clamp-2 break-words text-meta text-fg-2">{f.detail}</span>
        </>); })}</ul></section>)}
        {unsure.length > 0 && <section>{heading("Check with people", unsure.length)}<ul>{unsure.map((f) => row({ id: f.id, finding: f, unsure: true, name: f.title }, <><span className="line-clamp-2 break-words font-semibold">{f.title}</span><span className="mt-0.5 line-clamp-2 break-words text-meta text-fg-2">{f.detail}</span></>))}</ul></section>}
        {(charts.length > 0 || failed > 0) && <section>{heading("Also found")}<ul>
          {charts.map((c) => row(c, <span className="flex items-center gap-2.5 font-medium"><Icon name={PART[c.id] ?? "circle-info"} size={14} className="text-fg-2" /><span dangerouslySetInnerHTML={{ __html: c.name }} /></span>))}
          {failed > 0 && <li><button type="button" tabIndex={-1} data-entry-link onClick={() => { go("grade", undefined, undefined, true); setTimeout(() => document.getElementById("checks")?.scrollIntoView({ block: "start" }), 120); }} className="flex w-full items-center gap-2.5 rounded-control px-2.5 py-2.5 text-left font-medium hover:bg-hover"><Icon name="shield-check" size={14} className="text-fg-2" /><span className="flex-1">{plural(failed, "failed check")}</span><Icon name="arrow-right" size={11} className="text-fg-3" /></button></li>}
        </ul></section>}
        <div className="px-2.5 pt-5 text-meta text-fg-2"><SeenNote run={run} /><p>A problem only one {w.one} hit can still be real.</p></div>
      </div>
    </nav>
  );
  const pane = chosen && (
    <div className="-mr-[var(--page-gutter)] flex min-h-0 min-w-0 flex-1 flex-col">
      <div className={cx("flex h-12 shrink-0 items-center gap-1 border-b border-line-2 pr-gutter", beside && "pl-5")}>
        {!beside && <Button kind="ghost" size="small" icon="chevron-left" className="-ml-2.5" onClick={back}>Problems</Button>}
        <span className={cx("text-meta tabular-nums text-fg-2", !beside && "ml-auto")}>{at < found ? `${at + 1} of ${found}` : chosen.unsure ? "Check with people" : "Also found"}</span>
        <IconButton name="chevron-left" title="Previous" kind="ghost" disabled={at <= 0} onClick={() => open(entries[at - 1]!.id)} className="rotate-90" /><IconButton name="chevron-right" title="Next" kind="ghost" disabled={at >= entries.length - 1} onClick={() => open(entries[at + 1]!.id)} className="rotate-90" />
        {chosen.finding && <span className={cx("flex items-center gap-1", beside && "ml-auto")}><UsefulVote key={chosen.id} uuid={id} finding={chosen.id} />{!chosen.unsure && <CommentButton anchor={{ kind: "finding", key: chosen.id }} />}</span>}
      </div>
      <div ref={read} key={chosen.id} data-report data-selectable role="region" aria-label={chosen.name} tabIndex={0} className={cx("@container/read min-h-0 flex-1 overflow-y-auto pb-28 pr-gutter pt-5 outline-offset-[-2px]", beside && "pl-7")}>
        {chosen.unsure ? <article className="flex max-w-[72ch] flex-col gap-3"><h2 tabIndex={-1} className="text-pretty text-[22px] font-semibold leading-7 tracking-[-0.015em] outline-none">{chosen.finding!.title}</h2><p className="text-fg-2">{unsureNote(run)}</p><p className="text-pretty">{chosen.finding!.detail}</p>{chosen.finding!.shownWhy && <p className="text-meta text-fg-2">{chosen.finding!.shownWhy}</p>}</article>
          : chosen.finding ? <div className="max-w-[760px]"><Detail run={run} id={id} finding={chosen.finding} go={go} /></div>
          : <div className="one-part"><style>{`.one-part .rf>section:not(#${chosen.id}){display:none}.one-part .rf-block{margin-top:0!important}`}</style><TabCharts html={html} /></div>}
      </div>
    </div>
  );
  return <div ref={box} className="flex min-h-0 flex-1 flex-col"><div className={cx("mx-auto flex min-h-0 w-full flex-1", PADDED_FRAME)}>{(beside || !chosen) && list}{pane}</div></div>;
}
