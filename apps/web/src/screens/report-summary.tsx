"use client";
// The first tab of a finished report, one screen that says what to do: the verdict and the grade, four counts, the first fixes ready to copy, where people stopped and what already works. Below it, the kind's own card and charts, the way to every other tab, and what to ask real people.
// Shared links, exports and PDFs keep the engine's own drawing.
import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";
import { adSummary, byParts, completed, countedIn, docPart, gradeTone, inboxSummary, keyNumbers, mainAct, metHow, morePart, noGrade, overviewCaution, reportWords, resultNotes, scorecard, title, unnoticed, whole, type Finding, type KeyNumber, type Run } from "@climbos/engine";
import { climbable, ENDS, happy, ledges, reasons } from "@/lib/climb";
import { lower, plural } from "@/lib/format";
import { wordsOf, type Tab } from "@/lib/test-types";
import { Copy, cx, Icon, PANEL, Tag, textLink } from "@/ui/kit";
import { AdCard } from "./ad-card";
import { useComments } from "./comments";
import { DocCard } from "./doc-card";
import { InboxCard } from "./inbox-card";
import { MoreCard } from "./more-card";
import { severity } from "./problems";
import { SECTION, TabCharts, type Go } from "./report";
import { SocialCard } from "./social-card";

const FIX = /<section id="fix-these-first"[^>]*><h2>Fix these first<\/h2>/;
/** A quick check's own section has the three fixes the page opens with, so only its notes stay. Without a list it says something else, such as that nobody noticed the ad. */
export function withoutFixes(html: string): string {
  const m = FIX.exec(html);
  if (!m) return html;
  const end = html.indexOf("</section>", m.index), list = html.lastIndexOf("</ol>", end);
  if (end < 0 || list < m.index) return html;
  return html.slice(0, m.index) + html.slice(list + "</ol>".length, end) + html.slice(end + "</section>".length);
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


const FIRST = 3, RANK = ["critical", "high", "medium", "low"];
/** The problems to fix first, in the order the report's own list has them. A quick check lists its first three as they come. */
export const fixFirst = (run: Run): Finding[] => { const all = run.analysis?.findings ?? []; return (run.setup.quick ? all : [...all].sort((a, b) => RANK.indexOf(a.severity) - RANK.indexOf(b.severity) || b.visitors.length - a.visitors.length)).slice(0, FIRST); };

const Head = ({ children, action }: { children: ReactNode; action?: ReactNode }) => <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4"><h2 className={SECTION}>{children}</h2>{action}</div>;

/** The grade and its weakest part, or why there is none. It opens the Grade tab. */
function GradeBox({ run, onOpen }: { run: Run; onOpen?: () => void }) {
  const card = scorecard(run), none = noGrade(run);
  if (!card) return none ? <p className="max-w-[26ch] rounded-card bg-surface-2 p-4 font-medium">{none}</p> : null;
  const tone = gradeTone(card.letter), weak = [...card.scores].sort((a, b) => a.value - b.value)[0], [box, ink] = tone === "good" ? ["bg-lime-soft", "text-sage"] : tone === "bad" ? ["bg-red-soft", "text-red"] : ["bg-amber-soft", "text-amber"];
  const inside = <><span className={cx("block text-[44px] font-semibold leading-[48px]", ink)}><span className="sr-only">Grade </span>{card.letter}</span><span className="block font-medium tabular-nums">{whole(card.overall)} of 100</span>{weak && <span className="block text-meta text-fg-2">Weakest: {lower(weak.title)}, {whole(weak.value)}</span>}{run.setup.copy && <span className="block text-meta font-medium text-fg">Saved copy</span>}</>;
  const look = cx("min-w-[170px] shrink-0 rounded-card p-4 text-center @max-[640px]/page:w-full", box);
  return onOpen ? <button type="button" onClick={onOpen} className={cx(look, "hover:brightness-[0.98]")}>{inside}</button> : <div className={look}>{inside}</div>;
}
/** Good news green, bad news red, and nothing in between coloured. */
const ink = (k: KeyNumber) => { const share = k.of ? k.n / k.of : 0; return k.more === "good" ? (share >= 0.5 ? "text-sage" : k.n === 0 ? "text-red" : "text-fg") : k.more === "bad" ? (k.n === 0 ? "text-sage" : share >= 0.3 ? "text-red" : "text-fg") : "text-fg"; };
function Numbers({ run }: { run: Run }) {
  const all = keyNumbers(run);
  return all.length > 0 && <dl aria-label="In numbers" className={cx(PANEL, "grid grid-cols-2 gap-x-6 gap-y-4 @min-[820px]/page:grid-flow-col @min-[820px]/page:auto-cols-fr @min-[820px]/page:grid-cols-none")}>{all.map((k) => <div key={k.label} className="flex min-w-0 flex-col-reverse justify-end"><dt>{k.label}</dt><dd className={cx("text-[28px] font-semibold leading-[34px] tabular-nums", ink(k))}>{k.n} <span className="text-ui font-normal text-fg-2">{k.said}</span></dd></div>)}</dl>;
}

function Fixes({ run, id, open }: { run: Run; id: string; /** Opens the Problems tab. Missing in a quick check, which has none. */ open?: () => void }) {
  const fixes = fixFirst(run), all = run.analysis!.findings.length, n = completed(run).length, few = unnoticed(run);
  return (
    <section aria-label="Fix these first" className={cx(PANEL, "min-w-0")}>
      <Head action={open && all > 0 && <button type="button" onClick={open} className={cx(textLink, "min-h-6 font-medium")}>{all > FIRST ? `All ${all} problems` : "See the proof"}</button>}>{fixes.length ? "Fix these first" : "Nothing to fix"}</Head>
      {few && <p className="mb-3 text-pretty">{few.advice}</p>}
      {fixes.length ? <ol className="-mb-4 divide-y divide-line-2 border-t border-line-2">{fixes.map((f, i) => { const look = severity[f.severity]; return (
        <li key={f.id} className="flex flex-wrap items-start gap-x-3.5 gap-y-2.5 py-4">
          <span aria-hidden className="w-4 shrink-0 font-semibold tabular-nums text-fg-2">{i + 1}</span>
          <div className="min-w-0 flex-1 basis-72">
            {open ? <Link href={`/app/tests/${id}?tab=findings#${f.id}`} className="text-title hover:underline">{f.title}</Link> : <p className="text-title">{f.title}</p>}
            <p className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-fg-2"><Tag text={title("severity", f.severity)} icon={look.icon} tone={look.tone} /><span className="tabular-nums">{f.visitors.length} of {n}, {f.effort} fix</span></p>
            <p className="mt-1.5 max-w-[76ch] text-pretty">{f.recommendation}</p>
          </div>
          <Copy text={`${f.title}\n\n${f.recommendation}`} label="Copy the fix" kind={i ? undefined : "primary"} />
        </li>
      ); })}</ol> : !few && <p className="text-fg-2">No problems stood out in this test.</p>}
    </section>
  );
}

const NAMED = 5, BAR = ["bg-red", "bg-amber", "bg-leaf"];
/** The three ways a visit can end, with how many and who. Each opens those visits. */
function Stops({ run, onEnd }: { run: Run; onEnd: (n: number) => void }) {
  const all = useMemo(() => [...ledges(run)].reverse(), [run]), most = all.reduce((n, l) => n + l.people.length, 0);
  return (
    <section id="where-people-stopped" className={PANEL}><Head>Where people stopped</Head>
      <ul className="flex flex-col gap-1">{all.map((l) => {
        const names = l.people.slice(0, NAMED).map((v) => v.persona.name.trim().split(/\s+/)[0]), more = l.people.length - names.length;
        const inside = <><span className="flex items-baseline justify-between gap-3"><span className="font-medium">{l.label}</span><span className="tabular-nums">{l.people.length}</span></span><span aria-hidden className="my-1.5 block h-2.5 overflow-hidden rounded-tiny bg-press"><span className={cx("block h-full rounded-tiny", BAR[l.n] ?? BAR[ENDS - 1])} style={{ width: `${(l.people.length / Math.max(1, most)) * 100}%` }} /></span><span className="block text-meta text-fg-2">{names.length ? `${names.join(", ")}${more > 0 ? ` and ${more} more` : ""}` : "Nobody"}</span></>;
        return <li key={l.n}>{l.people.length ? <button type="button" onClick={() => onEnd(l.n)} className="-mx-2 block w-[calc(100%+16px)] rounded-control p-2 text-left hover:bg-hover">{inside}</button> : <div className="py-2">{inside}</div>}</li>;
      })}</ul>
    </section>
  );
}
function Works({ run, wide }: { run: Run; /** Alone in its row, so they stand side by side. */ wide?: boolean }) {
  const all = run.analysis!.strengths, n = completed(run).length;
  return all.length > 0 && <section className={PANEL}><Head>What already works</Head><ul className={wide ? "grid gap-x-12 gap-y-3 @min-[760px]/page:grid-cols-2" : "flex flex-col gap-3"}>{all.map((s) => <li key={s.title} className="flex items-start gap-2.5"><Icon name="circle-check" size={14} className="mt-[3px] text-sage" /><div className="min-w-0"><p className="font-medium">{s.title}</p><p className="text-meta text-fg-2">{s.detail}{s.visitors.length > 0 && <span className="whitespace-nowrap tabular-nums"> {s.visitors.length} of {n}.</span>}</p></div></li>)}</ul></section>;
}

/** What each of the other tabs holds, in a line from this very test. */
function Deeper({ run, tabs, go }: { run: Run; tabs: { id: Tab; title: string }[]; go: Go }) {
  const left = completed(run).filter((v) => !happy(v)), why = reasons(run.setup, left).slice(0, 2), card = scorecard(run), w = wordsOf(run.setup), checks = (run.audit?.checks.length ?? 0) > 0, weak = card && [...card.scores].sort((a, b) => a.value - b.value).slice(0, 2);
  const line: Partial<Record<Tab, string>> = {
    visitors: countedIn(run) ? "What each of them answered, in their own words." : why.length ? `Why they left: ${why.map((r) => `${lower(r.why)} (${r.n})`).join(", ")}. Every visit, step by step.` : "Every visit, step by step, and what they said.",
    pages: byParts(run) || countedIn(run) ? `The words that puzzled ${w.many}, and what made them believe it or not.` : `What ${w.many} pressed, how they felt and what they noticed.`,
    grade: weak ? `Lost most on ${weak.map((x) => lower(x.title)).join(" and ")}.${checks ? " Every check is there too." : ""}` : checks ? "What climbOS checked itself." : `How ${w.many} rated it, from 1 to 5.`,
    compare: "This test beside another one, or a new version.",
  };
  const doors = tabs.filter((t) => line[t.id]);
  return doors.length > 0 && <section className="py-3"><Head>Look deeper</Head><div className="grid gap-3 @min-[560px]/page:grid-cols-2 @min-[1000px]/page:grid-cols-4">{doors.map((t) => <button key={t.id} type="button" onClick={() => go(t.id, undefined, undefined, true)} className="flex flex-col items-stretch rounded-card border border-line-2 p-4 text-left hover:border-line-3 hover:bg-hover"><span className="flex items-center justify-between gap-2 font-semibold">{t.title}<Icon name="chevron-right" size={11} className="text-fg-3" /></span><span className="mt-1 block text-pretty text-fg-2">{line[t.id]}</span></button>)}</div></section>;
}
/** The card of an email, an ad, a post, a document and the like: what happened to it. */
export function KindCard({ run, open }: { run: Run; open?: (visitor: string, step: number) => void }) {
  return morePart(run) ? <MoreCard run={run} open={open} /> : inboxSummary(run) ? <InboxCard run={run} /> : adSummary(run) ? <AdCard run={run} /> : mainAct(run) ? <SocialCard run={run} /> : docPart(run) ? <DocCard run={run} open={open} /> : null;
}

export function SummaryTab({ run, id, html, tabs, go, onEnd, watch, notices, children }: { run: Run; id: string; /** The charts that belong here. */ html: string; tabs: { id: Tab; title: string }[]; go: Go; /** Everyone whose visit ended one way. */ onEnd: (n: number) => void; watch?: (visitor: string, step: number) => void; /** What a retest or a panel says, before the counts. */ notices?: ReactNode; children?: ReactNode }) {
  const a = run.analysis!, w = reportWords(run), battle = run.setup.battle !== undefined, notes = resultNotes(run), has = (t: Tab) => tabs.some((x) => x.id === t), ends = !byParts(run) && !battle && climbable(run), quick = run.setup.quick, rest = quick ? withoutFixes(html) : html;
  const works = a.strengths.length > 0 && !quick;
  return (
    <div className="flex flex-col gap-4">
      <div id="result" className="mb-2 flex flex-wrap items-start gap-x-10 gap-y-5">
        <div className="min-w-0 flex-1 basis-[420px]">
          <p className="text-meta text-fg-2">{metHow(run)}, {plural(completed(run).length, w.simulated)}{run.setup.signedIn ? ", signed in" : ""}</p>
          <h2 className={cx("mt-1 text-pretty break-words font-display leading-[1.2] tracking-[-0.01em]", a.headline.length > 110 ? "text-[24px]" : "text-[28px]")}>{a.headline}</h2>
          <Summary text={a.summary} />
          {run.setup.mode === "task" && <p className="mt-2 max-w-[72ch] break-words"><b>Their task:</b> {run.setup.task}</p>}
          {notes.map((n) => <p key={n} className="mt-2 max-w-[84ch] rounded-control bg-amber-soft px-3 py-2">{n}</p>)}
        </div>
        <GradeBox run={run} onOpen={has("grade") ? () => go("grade", undefined, undefined, true) : undefined} />
      </div>
      {notices}
      <Numbers run={run} />
      {!battle && <Fixes run={run} id={id} open={has("findings") ? () => go("findings", undefined, undefined, true) : undefined} />}
      {/* Under the fixes, a row of its own: how visits ended beside what to keep. One of them alone has the whole row. */}
      {!battle && (ends || works) && <div className={cx("grid grid-cols-[minmax(0,1fr)] gap-4", ends && works && "@min-[760px]/page:grid-cols-2")}>{ends && <Stops run={run} onEnd={onEnd} />}{works && <Works run={run} wide={!ends} />}</div>}
      <KindCard run={run} open={watch} />
      {rest && <TabCharts html={rest} />}
      <Deeper run={run} tabs={tabs} go={go} />
      {!quick && !battle && a.checkWithPeople.length > 0 && <section id="ask-real-people" className={PANEL}><Head>Ask real people</Head><p className="-mt-2 mb-3 text-fg-2">Simulated {w.many} can’t settle these.</p><ul className="flex flex-col gap-2">{a.checkWithPeople.map((q) => <li key={q} className="flex items-start gap-2.5"><Icon name="circle-question" size={14} className="mt-[3px] text-fg-3" /><span className="max-w-[88ch] text-pretty">{q}</span></li>)}</ul></section>}
      {children}
      <p className="text-meta text-fg-2">{overviewCaution(run) ?? w.caveat ?? "Good for finding problems, not for predicting sales or sign-ups."}</p>
    </div>
  );
}
