"use client";
// The opening of a finished report in the app: everyone stands on the hill where they stopped, and picking someone shows what they said and why they left.
// Shared links, exports and PDFs keep the engine's own drawing. When there is nothing true to draw, so does the app.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { completed, everyVisit, gradeTone, leaveTitle, leaveTone, noGrade, overviewCaution, reportWords, scorecard, title, whole, type Run, type Visit } from "@climbos/engine";
import { climbable, faces, firstPick, happy, lastWords, ledges, leftWords, movedSince, pageName, short, sinceWords, testBefore, TERRACES, type Since } from "@/lib/climb";
import { useData } from "@/lib/call";
import { lower, plural } from "@/lib/format";
import { reportTabs, wordsOf } from "@/lib/test-types";
import { hillButton, hillDark, HillScene, Stand } from "@/ui/hill";
import { cx, Icon, Tip } from "@/ui/kit";
import { useApp } from "./app";
import { useComments } from "./comments";
import type { Stored } from "./test";
import { Badge } from "./visitors";

/** The lowest terraces lie flat, so the words above them have room, and the right side climbs. */
export const TOPS = [0.88, 0.82, 0.75, 0.62, 0.5, 0.4];
const HEAD = '<div class=rf><header id="result" class=rf-hero>', END = "</header>";
/** The engine's overview without its drawn header, or null when it doesn't start with one. What people wrote is escaped there, so the first closing tag is the header's own. */
export function withoutHeader(html: string): string | null {
  const end = html.indexOf(END);
  return html.startsWith(HEAD) && end > 0 ? `<div class=rf>${html.slice(end + END.length)}` : null;
}
/** Whether the app draws the hill itself. */
export const drawsHill = (run: Run) => climbable(run);
export const first = (v: Visit) => v.persona.name.trim().split(/\s+/)[0]!;
export const calm = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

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
  return <><p className="mt-2.5 max-w-[60ch] text-pretty text-[15px] leading-[23px]">{head}{rest && <span hidden={!all}>{rest}</span>}</p>{rest && !marked && <button type="button" data-no-quote aria-expanded={all} onClick={() => setOpen(!open)} className="-ml-1.5 inline-flex h-10 items-center rounded-control px-1.5 font-medium underline underline-offset-2">{all ? "Show less" : "Read more"}</button>}</>;
}

/** Whose test came before this one, and where the same people stood. Loaded after the report is on screen, and only once. */
export function useSince(run: Run, info: Stored): Since | null {
  const { team } = useApp(), [ready, setReady] = useState(false), [since, setSince] = useState<Since | null | undefined>(undefined);
  useEffect(() => { const t = setTimeout(() => setReady(true), 600); return () => clearTimeout(t); }, []);
  const go = ready && since === undefined && !run.setup.condition && drawsHill(run), panel = run.setup.remembers !== undefined;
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
    <section aria-label={p.name} aria-live="polite" className={cx("flex flex-col gap-2.5 rounded-panel bg-white p-4 text-[#171f13] shadow-[0_10px_28px_rgb(23_31_19/0.18)]", className)}>
      <div className="flex items-center gap-2.5"><Badge person={p} size={36} /><div className="min-w-0"><p className="truncate font-semibold">{p.name}</p><p className="truncate text-meta text-[#5a6054]">{p.age}{p.occupation && `, ${lower(p.occupation)}`}</p></div></div>
      {said && <blockquote dir="auto" className="line-clamp-3 break-words text-[15px] leading-[21px]">“{said}”</blockquote>}
      <p className="text-meta"><span className={cx("font-semibold", tone === "bad" ? "text-[#a12f4b]" : tone === "good" ? "text-[#4d6043]" : "")}>{v.leaveReason === "satisfied" ? "Left satisfied" : `Left: ${lower(leaveTitle(run.setup, v.leaveReason))}`}</span> <span className="text-[#5a6054]">after {plural(v.steps.length, "step")}, on “{pageName(run, last)}”.{move && ` Last time: ${plural(move.before.steps.length, "step")}, ${leftWords(run.setup, move.before)}.`}</span></p>
      <div className="flex flex-wrap gap-2">
        {watch && <button type="button" onClick={() => watch(v.id, v.steps.length - 1)} className="inline-flex h-10 items-center gap-1.5 rounded-control border border-[#171f13]/15 px-3 font-medium hover:bg-[#f4f7ef] @max-[768px]/page:h-11"><Icon name="play" size={12} />Watch the visit</button>}
        {everyone && <button type="button" onClick={everyone} className="inline-flex h-10 items-center rounded-control border border-[#171f13]/15 px-3 font-medium hover:bg-[#f4f7ef] @max-[768px]/page:h-11">Everyone who stopped here</button>}
      </div>
    </section>
  );
}

export function ResultHill({ run, since, picked, onPick, onStep, onFix, watch }: { run: Run; since: Since | null; picked: string | null; onPick: (id: string) => void; onStep: (n: number) => void; /** Opens the problems. Missing when there are none. */ onFix?: () => void; watch?: OpenVisit }) {
  const all = useMemo(() => ledges(run), [run]), people = all.flatMap((l) => l.people), chosen = people.find((v) => v.id === picked) ?? firstPick(run.visits.filter((v) => people.includes(v)))!, a = run.analysis!, w = reportWords(run), kind = wordsOf(run.setup);
  const old = useMemo(() => all.map((l) => since?.moves.filter((m) => m.from === l.n) ?? []), [all, since]);
  const stood = useMemo(() => {
    const f = faces(all.map((l) => l.people), (n) => (old[n]!.length ? 2 : 3)), at = all.findIndex((l) => l.people.some((v) => v.id === chosen.id));
    // The person on the card always stands on the hill, in the place of the last one shown.
    return f.map((x, n) => (n === at && !x.shown.some((v) => v.id === chosen.id) ? { ...x, shown: [...x.shown.slice(0, -1), chosen] } : x));
  }, [all, old, chosen]);
  const card = useRef<HTMLDivElement>(null);
  // Under the hill, the card can be past the edge of the screen. It comes into view with the least movement.
  const pick = (id: string) => { onPick(id); requestAnimationFrame(() => card.current?.scrollIntoView?.({ block: "nearest", behavior: calm() ? "auto" : "smooth" })); };
  const n = completed(run).length, caution = overviewCaution(run) ?? w.caveat ?? "Good for finding problems, not for predicting sales or sign-ups.";
  return (
    <div id="result" className="@container relative">
      <HillScene flow wide label="How far each one got" tops={TOPS} words={<>
        <p className="text-meta">{title("mode", run.setup.mode)}, {plural(n, w.simulated)}{run.setup.signedIn ? ", signed in" : ""}</p>
        <h2 className={cx("mt-1.5 text-balance break-words font-display text-[32px] leading-[1.08] tracking-[-0.02em]", a.headline.length > 170 ? "@min-[700px]:text-[34px]" : "@min-[700px]:text-[42px]")}>{a.headline}</h2>
        <Summary text={a.summary} />
        {run.setup.mode === "task" && <p className="mt-2 max-w-[60ch] break-words"><b>Their task:</b> {run.setup.task}</p>}
        <p className="mt-2 max-w-[60ch] text-meta">{caution}</p>
        <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-3"><Grade run={run} />{onFix && <button type="button" onClick={onFix} className={cx(hillButton, hillDark)}>See what to fix first</button>}</div>
      </>}>
        <div role="toolbar" aria-label={`${kind.Many} on the hill, by how far they got`} onKeyDown={(e) => arrows(e, pick)}>
          {all.map((l) => {
            const f = stood[l.n]!, was = old[l.n]!;
            if (!l.people.length && !was.length) return null;
            return (
              <Stand key={l.n} tops={TOPS} n={l.n}>
                <span className="flex flex-col-reverse items-center gap-0.5 @min-[1180px]:flex-row @min-[1180px]:items-end">
                  {f.shown.map((v) => <Face key={v.id} visit={v} label={`${v.persona.name}, ${leftWords(run.setup, v)}`} on={v.id === chosen.id} tab={v.id === chosen.id ? 0 : -1} onClick={() => pick(v.id)} />)}
                  {f.more > 0 && <More n={f.more} label={`${f.more} more ${f.more === 1 ? kind.one : kind.many} stopped here`} tab={-1} onClick={() => onStep(l.n)} />}
                  {was.length > 0 && <Ring moves={was} />}
                </span>
              </Stand>
            );
          })}
        </div>
        <div className="hidden @min-[700px]:contents">{all.map((l) => l.label && <StepSign key={l.n} n={l.n} label={l.label} people={l.people.length} onClick={() => onStep(l.n)} />)}</div>
      </HillScene>
      <div ref={card} className="px-gutter pt-4 @min-[1180px]:pointer-events-none @min-[1180px]:absolute @min-[1180px]:inset-x-0 @min-[1180px]:bottom-5 @min-[1180px]:z-10 @min-[1180px]:mx-auto @min-[1180px]:max-w-[1320px] @min-[1180px]:pt-0">
        <PersonCard run={run} visit={chosen} since={since} watch={watch} everyone={() => onStep(all.find((l) => l.people.includes(chosen))!.n)} className="mx-auto max-w-[560px] border border-line-2 @min-[1180px]:pointer-events-auto @min-[1180px]:mr-14 @min-[1180px]:w-[clamp(372px,30cqw,400px)]" />
      </div>
    </div>
  );
}
/** One line under the hill: how to read it, and what changed since the same people came last. */
export function HillNote({ run, since }: { run: Run; since: Since | null }) {
  const top = completed(run).filter((v) => v.steps.length && happy(v)).length;
  return (
    <div className="mb-6 flex flex-col gap-1">
      {since && <p className="flex items-start gap-2 font-medium"><Icon name={since.further ? "circle-check" : "arrows-rotate"} size={13} className="mt-0.5 text-sage" /><span>{sinceWords(since)} <span className="font-normal text-fg-2">The same {since.both} people came both times.{since.moves.length > 0 && <span className="@max-[1179px]/page:hidden"> A dashed ring marks where someone stood before.</span>}</span></span></p>}
      <p className="text-meta text-fg-2">The higher someone stands, the more steps they took. {top ? `${top === 1 ? "The one" : `The ${top}`} at the top left satisfied.` : "Nobody left satisfied, so the top is empty."}</p>
    </div>
  );
}
/** Where people stood last time. The card says the same in words, so on a phone, where there is no room, it is left out. */
function Ring({ moves }: { moves: Since["moves"] }) {
  const [m] = moves, says = moves.length === 1 ? `${short(first(m!.visit))} was here` : `${moves.length} were here`;
  return (
    <span aria-hidden className="relative ml-1.5 hidden @min-[1180px]:block">
      <span className="absolute bottom-full left-1/2 mb-1.5 -translate-x-1/2 whitespace-nowrap rounded-chip bg-white/90 px-1.5 py-0.5 text-meta text-[#171f13]">{says}</span>
      <span className="block size-[46px] rounded-full border-2 border-dashed border-current p-[3px] [&>span]:!size-full [&>span]:opacity-40"><Badge person={m!.visit.persona} size={46} /></span>
    </span>
  );
}
/** The name of a terrace. Pressing it opens that step. */
function StepSign({ n, label, people, onClick }: { n: number; label: string; people: number; onClick: () => void }) {
  return (
    <Tip text="See everyone who stopped here"><button type="button" aria-label={`${label}: see the ${people === 1 ? "one" : people} who stopped here`} onClick={onClick} className="group absolute flex h-10 max-w-[calc(100%/6-12px)] -translate-x-1/2 items-center" style={{ left: `${((n + 0.5) / TERRACES) * 100}%`, top: `calc(${TOPS[n]! * 100}% + 5px)` }}>
      <span className="flex min-w-0 items-center gap-1.5 rounded-chip bg-white px-2 py-1 text-meta font-medium text-[#171f13] group-hover:bg-[#f4f7ef]"><span className="truncate">{label}</span><Icon name="chevron-right" size={9} className="shrink-0 text-[#5a6054]" /></span>
    </button></Tip>
  );
}
export const hasFindings = (run: Run) => (run.analysis?.findings.length ?? 0) > 0;
export const findingsTab = (run: Run) => reportTabs(run.setup).some((t) => t.id === "findings");
