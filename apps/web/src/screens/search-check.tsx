"use client";
// Search check, one result: what to do first, what keeps search engines and assistants out, and which questions the pages leave open. No score: each check says what was seen and how to fix it.
import { checkCount, hostOf, inOrder, notAsked, notLooked, pagePath, readSaid, RESULT_WORDS, SEARCH_NEEDLESS, SEARCH_NOTE, SEARCH_PARTS, type SearchAnswer, type SearchAsk, type SearchBody, type SearchCheck, type SearchResult, type SiteSeen } from "@climbos/engine";
import { plural } from "@/lib/format";
import { Copy, cx, Icon, type IconName, Notice, PANEL, Tag, textLink } from "@/ui/kit";
import { useApp } from "./app";
import { type Shown, WorkPage } from "./desk-page";
import { DoFirst, PART } from "./made-page";
import { blankCheck, checkDraft } from "./search-check-new";

type W = Shown<SearchAsk, SiteSeen, SearchBody> & { body: SearchBody };
const LOOK: Record<SearchResult, { icon: IconName; color: string; tone: "red" | "amber" | "green" | "gray" }> = { fail: { icon: "circle-xmark", color: "text-red", tone: "red" }, warning: { icon: "triangle-exclamation", color: "text-amber", tone: "amber" }, pass: { icon: "circle-check", color: "text-sage", tone: "green" }, notChecked: { icon: "circle-minus", color: "text-fg-2", tone: "gray" } };

export function SearchCheckPage({ id }: { id: string }) {
  const { team } = useApp();
  return (
    <WorkPage<SearchAsk, SiteSeen, SearchBody> tool="search" id={id} kind={(w) => (w.body?.pages.length ? plural(w.body.pages.length, "page") : "Website")} doing={(w) => (w.material ? "Looking for what buyers ask on your pages" : "Reading the website")} sees="They see the whole result, without its cost or your team."
      again={{ title: "Check again", fill: (w) => { checkDraft.team = team; checkDraft.now = { ...blankCheck(), url: w.ask.url }; } }}>
      {(w) => <Result w={w} />}
    </WorkPage>
  );
}
function Result({ w: { body: b } }: { w: W }) {
  const open = b.questions?.filter((q) => q.page === null) ?? [], said = b.questions?.filter((q) => q.page !== null) ?? [], part = readSaid(b.pages);
  return (
    <div className="flex flex-col gap-5">
      <DoFirst v={b} />
      {b.closed && <Notice tone="amber" text={b.closed} />}
      {SEARCH_PARTS.map((p) => { const its = b.checks.filter((c) => c.part === p.id); return <section key={p.id} className={PANEL}><h2 className={PART}>{p.title}</h2><p className="text-fg-2">{checkCount(its)}</p><ul className="mt-1.5 divide-y divide-line-2">{inOrder(its).map((c) => <Check key={c.id} c={c} />)}
        {notLooked(its).map((n) => <li key={n.why} className="flex gap-2.5 py-3.5 last:pb-0"><Icon name="circle-minus" size={14} className="mt-[3px] text-fg-2" /><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-x-2.5 gap-y-1"><h3 className="text-pretty font-medium">{n.titles.join(", ")}</h3><Tag text={RESULT_WORDS.notChecked} /></div><p className="max-w-[76ch] text-pretty break-words text-fg-2">{n.why}</p></div></li>)}
      </ul></section>; })}
      <section className={PANEL}><h2 className={PART}>Does it answer what people ask?</h2>
        <p className="text-pretty text-fg-2">{b.questions ? `Your pages answer ${said.length} of ${plural(b.questions.length, "question")} people may ask before they decide.` : notAsked(b.closed)}</p>{part && b.questions && <p className="mt-1 text-pretty text-fg-2">{part}</p>}
        {open.length > 0 && <><h3 className="mt-4 text-title">{part ? "Not found in what was read" : "Not answered yet"}</h3><ul className="divide-y divide-line-2">{open.map((q) => <Missing key={q.question} q={q} part={part !== null} />)}</ul></>}
        {said.length > 0 && <><h3 className="mt-4 text-title">Your pages answer these</h3><ul className="divide-y divide-line-2">{said.map((q) => <li key={q.question} className="flex gap-2.5 py-3.5 last:pb-0"><Icon name="circle-check" size={14} className="mt-[3px] text-sage" /><div className="min-w-0"><p className="text-pretty font-medium">{q.question}</p><p className="mt-1 max-w-[76ch] text-pretty border-l-2 border-line-3 pl-3 text-fg"><bdi>“{q.quote}”</bdi></p><PageLink url={q.page!} className="mt-1 pl-3" /></div></li>)}</ul></>}
      </section>
      {b.pages.length > 0 && <section className={PANEL}><h2 className={PART}>Pages that were read</h2><ul className="mt-2 flex flex-col gap-1.5">{b.pages.map((p) => <li key={p.url} className="min-w-0"><span className="block truncate">{p.title || "A page without a title"}</span><PageLink url={p.url} />{p.read !== undefined && <span className="block text-meta text-fg-2">The first {p.read.toLocaleString("en-US")} characters</span>}</li>)}</ul></section>}
      <p className="text-pretty text-meta text-fg-2">{SEARCH_NOTE} {SEARCH_NEEDLESS}</p>
    </div>
  );
}
function Check({ c }: { c: SearchCheck }) {
  const look = LOOK[c.result];
  return (
    <li className="flex gap-2.5 py-3.5 last:pb-0"><Icon name={look.icon} size={14} className={cx("mt-[3px]", look.color)} />
      <div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-x-2.5 gap-y-1"><h3 className="font-medium">{c.title}</h3>{c.result !== "pass" ? <Tag text={RESULT_WORDS[c.result]} tone={look.tone} /> : <span className="sr-only">{RESULT_WORDS.pass}</span>}</div>
        <p className="max-w-[76ch] text-pretty break-words text-fg-2">{c.seen}</p>
        {c.do && <p className="mt-1 max-w-[76ch] text-pretty break-words">{c.do}.</p>}
        {c.examples.length > 0 && <ul className="mt-1.5 flex flex-col gap-1 border-l-2 border-line-3 pl-3 text-meta text-fg-2">{c.examples.map((x) => <li key={x} className="break-words">{x}</li>)}</ul>}
      </div>
    </li>
  );
}
/** A question no page answers, with new words that hold only what the site or the owner said, and gaps for the rest. */
function Missing({ q, part }: { q: SearchAnswer; /** Some page was read in part, so the answer can be there. */ part: boolean }) {
  return (
    <li className="flex gap-2.5 py-3.5 last:pb-0"><Icon name="circle-question" size={14} className="mt-[3px] text-amber" />
      <div className="flex min-w-0 flex-1 flex-col items-start gap-1.5"><p className="text-pretty font-medium">{q.question}</p>
        {q.add ? <div className="flex w-full max-w-[76ch] flex-col items-start gap-2.5 rounded-control bg-surface p-3.5"><p className="text-pretty break-words">{q.add}</p><Copy text={q.add} label="Copy the new words" /></div> : <p className="text-pretty text-fg-2">{part ? "If no page says it further down, write" : "Write"} the answer in your own words. climbOS found nothing in what it read to write it from.</p>}
        {q.needs && <p className="text-pretty text-fg-2">Only you know: {q.needs}</p>}
        {q.where && <p className="text-meta text-fg-2">It would fit on <PageLink url={q.where} inline /></p>}
      </div>
    </li>
  );
}
function PageLink({ url, className, inline }: { url: string; className?: string; inline?: boolean }) {
  const words = pagePath(url) === "/" ? hostOf(url) : pagePath(url);
  return /^https?:\/\//.test(url) ? <a href={url} target="_blank" rel="noreferrer" className={cx(textLink, "text-meta", inline ? "break-all" : "block w-fit max-w-full truncate", className)}>{words}</a> : <span className={className}>{words}</span>;
}
