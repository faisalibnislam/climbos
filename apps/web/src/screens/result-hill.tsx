"use client";
// The opening of a finished report in the app: the grade, the headline and what to fix first. Then a hill where everyone stands by how their visit ended, and picking someone shows what they said and why they left.
// Shared links, exports and PDFs keep the engine's own drawing. When there is nothing true to draw, so does the app.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { completed, everyVisit, gradeTone, leaveTitle, leaveTone, metHow, noGrade, overviewCaution, reportWords, scorecard, title, whole, type Finding, type Run, type Visit } from "@climbos/engine";
import { climbable, ENDS, faces, firstPick, lastWords, ledges, leftWords, movedSince, pageName, short, sinceWords, testBefore, type Since } from "@/lib/climb";
import { useData } from "@/lib/call";
import { lower, plural } from "@/lib/format";
import { reportTabs, wordsOf } from "@/lib/test-types";
import { HillBox, Stand } from "@/ui/hill";
import { Button, Copy, cx, Icon, Tag, textLink } from "@/ui/kit";
import { useApp } from "./app";
import { useComments } from "./comments";
import { Item } from "./problem-item";
import { severity } from "./problems";
import type { Stored } from "./test";
import { Badge } from "./visitors";
import { calm } from "@/lib/calm";

/** The hill of a running test. The lowest terraces lie flat, so the words above them have room, and the right side climbs. */
export const TOPS = [0.88, 0.82, 0.75, 0.62, 0.5, 0.4];
/** The three ends of a finished report. */
const END_TOPS = [0.8, 0.59, 0.38];
const HEAD = '<div class=rf><header id="result" class=rf-hero>', END = "</header>";
/** The engine's overview without its drawn header, or null when it doesn't start with one. What people wrote is escaped there, so the first closing tag is the header's own. */
export function withoutHeader(html: string): string | null {
  const end = html.indexOf(END);
  return html.startsWith(HEAD) && end > 0 ? `<div class=rf>${html.slice(end + END.length)}` : null;
}
const FIX = /<section id="fix-these-first"[^>]*><h2>Fix these first<\/h2>/;
/** The rest of the overview, without saying again what the page opens with. A full report keeps its list of every problem by the size of the fix, under that name. A quick check has the same three fixes, so only its notes stay. */
export function withoutFixes(report: string, quick: boolean): string {
  // The summary's own two rows about problems go too. "Do first" stays when it isn't a problem, such as an ad nobody noticed.
  const html = report.replace(/<div><dt>Top problems<\/dt><dd>.*?<\/dd><\/div>/s, "").replace(/<div class=rf-do><dt>Do first<\/dt><dd><a href.*?<\/dd><\/div>/s, "").replace("<h2>In five lines</h2>", "<h2>In short</h2>"), m = FIX.exec(html);
  if (!m) return html;
  if (!quick) return html.replace("<h2>Fix these first</h2>", "<h2>Problems by size of fix</h2>");
  const end = html.indexOf("</section>", m.index), list = html.lastIndexOf("</ol>", end);
  // Without a list the section says something of its own, such as that nobody noticed the ad.
  if (end < 0 || list < m.index) return html;
  return html.slice(0, m.index) + html.slice(list + "</ol>".length, end) + html.slice(end + "</section>".length);
}
/** Whether the app draws the hill itself. */
export const drawsHill = (run: Run) => climbable(run);
export const first = (v: Visit) => v.persona.name.trim().split(/\s+/)[0]!;

const RING = { good: "bg-[#5c8f2c]", mid: "bg-[#8d8f88]", bad: "bg-[#c8385a]" };
/** A person on a hill: a button with a name. */
export function Face({ visit: v, label, on, dim, plain, tab, onClick }: { visit: Visit; label: string; on?: boolean; dim?: boolean; /** Still on their way, so the ring says nothing about how it ended. */ plain?: boolean; tab?: number; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} title={v.persona.name} aria-pressed={on} tabIndex={tab} data-person={v.id} onClick={onClick}
      className={cx("relative block size-11 shrink-0 rounded-full p-[3px] shadow-[0_6px_14px_-6px_rgb(0_0_0/0.35)] outline-offset-4 transition-[scale,opacity] duration-200 hover:scale-105 @min-[1180px]:size-[52px] [&>span]:!size-full", plain ? "bg-white" : RING[leaveTone(v.leaveReason)], on ? "z-10 scale-110 ring-[3px] ring-current" : "ring-2 ring-white", dim && "opacity-55 grayscale hover:opacity-100")}>
      <Badge person={v.persona} size={52} />
    </button>
  );
}
export const More = ({ n, label, tab, onClick }: { n: number; label: string; tab?: number; onClick: () => void }) => <button type="button" aria-label={label} tabIndex={tab} data-person={`more${label}`} onClick={onClick} className="grid size-11 shrink-0 place-items-center rounded-full bg-white text-ui font-semibold tabular-nums text-[#171f13] shadow-[0_6px_14px_-6px_rgb(0_0_0/0.35)] outline-offset-4 hover:bg-[#f4f7ef] @min-[1180px]:size-[52px] @min-[1180px]:text-[15px]">+{n}</button>;
/** Left and right, or up and down, go from one person to the next. Only one of them is a stop for the Tab key. */
export function arrows(e: KeyboardEvent<HTMLElement>, pick?: (id: string) => void) {
  const by = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key], all = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-person]")], at = all.indexOf(document.activeElement as HTMLElement);
  if (at < 0 || e.metaKey || e.ctrlKey || e.altKey || (!by && e.key !== "Home" && e.key !== "End")) return;
  e.preventDefault(); e.stopPropagation();
  const next = by ? all[(at + by + all.length) % all.length]! : e.key === "Home" ? all[0]! : all.at(-1)!;
  next.focus();
  const id = next.dataset.person!;
  if (!id.startsWith("more")) pick?.(id);
}

const TONE = { good: "#5c8f2c", warn: "#b3560f", bad: "#c8385a" } as Record<string, string>;
function Grade({ run }: { run: Run }) {
  const card = scorecard(run), none = noGrade(run);
  if (!card) return none ? <p className="max-w-[26ch] font-medium">{none}</p> : null;
  const c = TONE[gradeTone(card.letter)] ?? "#8d8f88";
  return (
    <span className="flex items-center gap-2.5">
      <span aria-hidden className="grid size-14 shrink-0 place-items-center rounded-full shadow-[0_6px_14px_-6px_rgb(0_0_0/0.35)]" style={{ background: `conic-gradient(${c} ${card.overall}%, #e6e9e0 0)` }}><span className="grid size-11 place-items-center rounded-full bg-white text-[22px] font-semibold" style={{ color: c }}>{card.letter}</span></span>
      <span className="leading-tight"><span className="block font-semibold">Grade {card.letter}</span><span className="tabular-nums">{whole(card.overall)} of 100</span></span>
    </span>
  );
}

/** The first two sentences, and the rest. Sentences end differently in other languages, so the browser says where. */
export function twoSentences(text: string): [string, string] {
  if (text.length < 200) return [text, ""];
  const all = typeof Intl.Segmenter === "function" ? [...new Intl.Segmenter(undefined, { granularity: "sentence" }).segment(text)].map((s) => s.segment) : text.split(/(?<=[.!?。])\s+/);
  let head = "";
  for (const [n, s] of all.entries()) { if (n > 0 && (n > 1 || head.length + s.length > 240)) break; head += s; }
  const rest = text.slice(head.length);
  return rest.trim().length < 40 ? [text, ""] : [head, rest];
}
function Summary({ text }: { text: string }) {
  const [head, rest] = useMemo(() => twoSentences(text), [text]), [open, setOpen] = useState(false), flat = (s: string) => s.replace(/\s+/g, "");
  // Someone commented on words that are folded away: they show at once, so the comment has something to point at.
  const marked = useComments()?.data?.threads.some((t) => !t.resolvedAt && t.anchor.kind === "text" && t.anchor.quote && flat(text).includes(flat(t.anchor.quote)) && !flat(head).includes(flat(t.anchor.quote))) ?? false;
  const all = open || marked;
  return <p className="mt-2 max-w-[84ch] text-pretty text-[15px] leading-[22px]">{head}{rest && <span hidden={!all}>{rest}</span>}{rest && !marked && <> <button type="button" data-no-quote aria-expanded={all} onClick={() => setOpen(!open)} className={cx(textLink, "inline-flex min-h-6 items-center font-medium")}>{all ? "Show less" : "Read more"}</button></>}</p>;
}

/** Whose test came before this one, and where the same people stood. Loaded after the report is on screen, and only once. */
export function useSince(run: Run, info: Stored): Since | null {
  const { team } = useApp(), [ready, setReady] = useState(false), [since, setSince] = useState<Since | null | undefined>(undefined);
  useEffect(() => { const t = setTimeout(() => setReady(true), 600); return () => clearTimeout(t); }, []);
  const go = ready && since === undefined && !run.setup.condition && drawsHill(run), panel = run.setup.remembers !== undefined && !info.subject;
  const { data: recalled } = useData("panels.previous", go && !info.retestOf && panel ? { team, uuid: info.uuid } : null);
  // The two sides of a comparison are read together, so neither is held against an older test.
  const { data: site } = useData("projects.tests", go && !info.retestOf && !panel && !info.pair ? { team, host: info.host } : null);
  const uuid = info.retestOf ?? (panel ? recalled : site && testBefore(site.tests, info));
  const { data: old } = useData("runs.get", go && uuid ? { team, uuid } : null);
  useEffect(() => {
    if (go && site && !uuid) return setSince(null);
    if (!go || !old) return;
    let found: Since | null = null;
    try { const r = JSON.parse(old.body) as Run; found = movedSince({ ...r, visits: everyVisit(r.setup, old.visits.map((v) => JSON.parse(v.body) as Visit)) }, run); } catch { /* an old test that can't be read is not compared */ }
    setSince(found);
  }, [go, old, run, site, uuid]);
  return since ?? null;
}

export type OpenVisit = (visitor: string, step: number) => void;
/** What someone said last, who they are and why they left. */
export function PersonCard({ run, visit: v, since, watch, everyone, className }: { run: Run; visit: Visit; since?: Since | null; watch?: OpenVisit; everyone?: () => void; className?: string }) {
  const said = lastWords(v), move = since?.moves.find((m) => m.visit.id === v.id), last = v.steps.at(-1)!, p = v.persona, tone = leaveTone(v.leaveReason);
  return (
    <section aria-label={p.name} aria-live="polite" className={cx("flex flex-col gap-2.5 rounded-card border border-line-2 bg-surface p-4", className)}>
      <div className="flex items-center gap-2.5"><Badge person={p} size={36} /><div className="min-w-0"><p className="truncate font-semibold">{p.name}</p><p className="truncate text-meta text-fg-2">{p.age}{p.occupation && `, ${lower(p.occupation)}`}</p></div></div>
      {said && <blockquote dir="auto" className="line-clamp-3 break-words text-[15px] leading-[21px]">“{said}”</blockquote>}
      <p className="text-meta"><span className={cx("font-semibold", tone === "bad" ? "text-red" : tone === "good" ? "text-sage" : "")}>{v.leaveReason === "satisfied" ? "Left satisfied" : `Left: ${lower(leaveTitle(run.setup, v.leaveReason))}`}</span> <span className="text-fg-2">after {plural(v.steps.length, "step")}, on “{pageName(run, last)}”.{move && ` Last time: ${plural(move.before.steps.length, "step")}, ${leftWords(run.setup, move.before)}.`}</span></p>
      <div className="mt-auto flex flex-wrap gap-2 pt-1 @max-[768px]/page:[&>button]:h-11">
        {watch && <Button size="large" icon="play" onClick={() => watch(v.id, v.steps.length - 1)}>Watch the visit</Button>}
        {everyone && <Button size="large" onClick={everyone}>Everyone who ended this way</Button>}
      </div>
    </section>
  );
}

const FIRST = 3, RANK = ["critical", "high", "medium", "low"];
/** The problems to fix first, in the order the report's own list has them. A quick check lists its first three as they come. */
export const fixFirst = (run: Run): Finding[] => { const all = run.analysis?.findings ?? []; return (run.setup.quick ? all : [...all].sort((a, b) => RANK.indexOf(a.severity) - RANK.indexOf(b.severity) || b.visitors.length - a.visitors.length)).slice(0, FIRST); };

/** What a report opens with: the verdict in a few lines, and the first fixes, ready to copy. */
export function ResultTop({ run, id, onFix, fixes: lists = true }: { run: Run; id: string; /** Left out where the report itself says what to change first. */ fixes?: boolean; /** Opens every problem with its evidence. Missing when there is no such tab, or no problem. */ onFix?: () => void }) {
  const a = run.analysis!, w = reportWords(run), n = completed(run).length, caution = overviewCaution(run) ?? w.caveat ?? "Good for finding problems, not for predicting sales or sign-ups.", fixes = fixFirst(run), all = a.findings.length, own = findingsTab(run);
  return (
    <div id="result" className="mx-auto w-full max-w-[1080px]">
      <div className="flex flex-wrap items-start gap-x-10 gap-y-4">
        <div className="min-w-0 flex-1 basis-[420px]">
          <p className="text-meta text-fg-2">{metHow(run)}, {plural(n, w.simulated)}{run.setup.signedIn ? ", signed in" : ""}</p>
          <h2 className={cx("mt-1 text-pretty break-words font-display leading-[1.12] tracking-[-0.015em]", a.headline.length > 110 ? "text-[24px]" : "text-[30px]")}>{a.headline}</h2>
          <Summary text={a.summary} />
          {run.setup.mode === "task" && <p className="mt-2 max-w-[72ch] break-words"><b>Their task:</b> {run.setup.task}</p>}
        </div>
        <Grade run={run} />
      </div>
      {lists && <section aria-label="Fix these first" className="mt-4">
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-x-4"><h2 className="text-section-title">{fixes.length ? "Fix these first" : "Nothing to fix"}</h2>{onFix && <button type="button" onClick={onFix} className={cx(textLink, "min-h-6 text-meta font-medium")}>{all > FIRST ? `All ${all} problems` : "See the evidence"}</button>}</div>
        {fixes.length ? <ul className="divide-y divide-line rounded-card border border-line-2 bg-surface">{fixes.map((f, i) => { const look = severity[f.severity]; return (
          <Item key={f.id} tight icon={look.icon} tone={look.tone} name={f.title} href={own ? `/app/tests/${id}?tab=findings#${f.id}` : undefined} tag={<Tag text={title("severity", f.severity)} tone={look.tone} />} where={`${f.visitors.length} of ${n} ${w.many} hit it, ${f.effort} fix`}
            actions={<Copy text={`${f.title}\n\n${f.recommendation}`} label="Copy the fix" kind={i ? undefined : "primary"} />}><p><span className="font-medium">Fix:</span> {f.recommendation}</p></Item>
        ); })}</ul> : <p className="text-fg-2">No problems stood out in this test.</p>}
      </section>}
      <p className="mt-3 text-meta text-fg-2">{caution}</p>
    </div>
  );
}

/** Where everyone ended: left early, looked and left, or got what they came for. The card beside it says it in the person's own words. */
export function ResultHill({ run, since, picked, onPick, onStep, watch }: { run: Run; since: Since | null; picked: string | null; onPick: (id: string) => void; onStep: (n: number) => void; watch?: OpenVisit }) {
  const all = useMemo(() => ledges(run), [run]), people = all.flatMap((l) => l.people), chosen = people.find((v) => v.id === picked) ?? firstPick(run.visits.filter((v) => people.includes(v)))!, kind = wordsOf(run.setup);
  const old = useMemo(() => all.map((l) => since?.moves.filter((m) => m.from === l.n) ?? []), [all, since]);
  const stood = useMemo(() => {
    const f = faces(all.map((l) => l.people), (n) => (old[n]!.length ? 3 : 4)), at = all.findIndex((l) => l.people.some((v) => v.id === chosen.id));
    // The person on the card always stands on the hill, in the place of the last one shown.
    return f.map((x, n) => (n === at && !x.shown.some((v) => v.id === chosen.id) ? { ...x, shown: [...x.shown.slice(0, -1), chosen] } : x));
  }, [all, old, chosen]);
  const card = useRef<HTMLDivElement>(null);
  // Under the hill, the card can be past the edge of the screen. It comes into view with the least movement.
  const pick = (id: string) => { onPick(id); requestAnimationFrame(() => card.current?.scrollIntoView?.({ block: "nearest", behavior: calm() ? "auto" : "smooth" })); };
  return (
    <section id="where-people-stopped" className="flex flex-col gap-3">
      <div><h2 className="text-section-title">Where people stopped</h2><HillNote since={since} /></div>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 @min-[960px]/page:grid-cols-[minmax(0,1fr)_340px]">
        <HillBox label="How each visit ended" tops={END_TOPS} className="h-[310px]">
          <div role="toolbar" aria-label={`${kind.Many} on the hill, by how their visit ended`} onKeyDown={(e) => arrows(e, pick)}>
            {all.map((l) => {
              const f = stood[l.n]!, was = old[l.n]!;
              if (!l.people.length && !was.length) return null;
              return (
                <Stand key={l.n} tops={END_TOPS} n={l.n}>
                  <span className="flex w-[94px] flex-wrap-reverse items-end justify-center gap-1.5 @min-[620px]:w-auto @min-[620px]:flex-nowrap">
                    {f.shown.map((v) => <Face key={v.id} visit={v} label={`${v.persona.name}, ${leftWords(run.setup, v)}`} on={v.id === chosen.id} tab={v.id === chosen.id ? 0 : -1} onClick={() => pick(v.id)} />)}
                    {f.more > 0 && <More n={f.more} label={`${f.more} more ${f.more === 1 ? kind.one : kind.many} ended this way`} tab={-1} onClick={() => onStep(l.n)} />}
                    {was.length > 0 && <Ring moves={was} />}
                  </span>
                </Stand>
              );
            })}
          </div>
          {all.map((l) => <EndSign key={l.n} n={l.n} label={l.label} people={l.people.length} onClick={() => onStep(l.n)} />)}
        </HillBox>
        <div ref={card} className="flex"><PersonCard run={run} visit={chosen} since={since} watch={watch} everyone={() => onStep(all.find((l) => l.people.includes(chosen))!.n)} className="w-full" /></div>
      </div>
    </section>
  );
}
/** How to read the hill, and what changed since the same people came last. */
function HillNote({ since }: { since: Since | null }) {
  return (
    <>
      <p className="text-fg-2">The higher someone stands, the closer they got to what they came for. Press a face to read why they left.</p>
      {since && <p className="mt-1 flex items-start gap-2 font-medium"><Icon name={since.further ? "circle-check" : "arrows-rotate"} size={13} className="mt-0.5 text-sage" /><span>{sinceWords(since)} <span className="font-normal text-fg-2">The same {since.both} people came both times.{since.moves.length > 0 && <span className="@max-[768px]/page:hidden"> A dashed ring marks where someone stood before.</span>}</span></span></p>}
    </>
  );
}
/** Where people stood last time. The card says the same in words, so on a phone, where there is no room, it is left out. */
function Ring({ moves }: { moves: Since["moves"] }) {
  const [m] = moves, says = moves.length === 1 ? `${short(first(m!.visit))} was here` : `${moves.length} were here`;
  return (
    <span aria-hidden className="relative ml-1 hidden @min-[620px]:block">
      <span className="absolute bottom-full left-1/2 mb-1.5 -translate-x-1/2 whitespace-nowrap rounded-chip bg-white/90 px-1.5 py-0.5 text-meta text-[#171f13]">{says}</span>
      <span className="block size-[42px] rounded-full border-2 border-dashed border-current p-[3px] [&>span]:!size-full [&>span]:opacity-40"><Badge person={m!.visit.persona} size={42} /></span>
    </span>
  );
}
/** What a terrace means and how many ended there. Pressing it shows everyone who did. */
function EndSign({ n, label, people, onClick }: { n: number; label: string; people: number; onClick: () => void }) {
  const inside = <span className="flex items-center gap-1.5 rounded-chip bg-white px-2 py-1 text-left text-meta font-medium leading-4 text-[#171f13] group-hover:bg-[#f4f7ef]"><b className="tabular-nums">{people}</b><span>{label}</span>{people > 0 && <Icon name="chevron-right" size={9} className="shrink-0 text-[#5a6054]" />}</span>, place = "group absolute flex min-h-10 w-max max-w-[calc(100%/3-10px)] -translate-x-1/2 items-start pt-1.5", style = { left: `${((n + 0.5) / ENDS) * 100}%`, top: `${END_TOPS[n]! * 100}%` };
  return people ? <button type="button" aria-label={`${label}: see the ${people === 1 ? "one" : people}`} onClick={onClick} className={place} style={style}>{inside}</button> : <span className={place} style={style}>{inside}</span>;
}
export const hasFindings = (run: Run) => (run.analysis?.findings.length ?? 0) > 0;
export const findingsTab = (run: Run) => reportTabs(run.setup).some((t) => t.id === "findings");
