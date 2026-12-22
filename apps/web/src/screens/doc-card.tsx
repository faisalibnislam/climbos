// How far people got in a deck or a proposal, what stuck of a one-pager and what they did with a job post, at the top of the overview. Counted from the pages they stood on.
import { Fragment, useState } from "react";
import { BAD_THERE, boardText, committee, FINDING, glanceText, remembered, REMEMBERED_HOW, SEATS, sheetText, title, unseatedNote, type Persona, type Run, type SheetText } from "@climbos/engine";
import { Button, cx, Icon } from "@/ui/kit";
import { Frame, Lines, Note, outOf } from "./social-card";
import { Badge } from "./visitors";

/** Opens the replay of a visitor at a step. */
type Open = (visitor: string, step: number) => void;
const LIST = "divide-y divide-line-2 rounded-card border border-line-2", TONES = { good: "bg-leaf", bad: "bg-amber", mid: "bg-press" } as const;
/** More people than this are a bar, not a mark each. */
const MARKS = 25;
const Dot = ({ tone }: { tone: keyof typeof TONES }) => <span className={cx("size-2 shrink-0 rounded-full", TONES[tone])} />;
const Finding = ({ children }: { children: string }) => <p><span className="font-semibold">{children}</span> {FINDING}</p>;
const Face = ({ person, children }: { person: Persona; children?: React.ReactNode }) => <span className="flex min-w-0 items-center gap-2.5"><Badge person={person} size={28} /><span className="min-w-0 [overflow-wrap:anywhere]">{person.name}{children}</span></span>;

/** People's own words, as words. */
function Said({ all }: { all: { persona: Persona; words: React.ReactNode }[] }) {
  return (
    <ul className="flex flex-col gap-3 rounded-card border border-line-2 p-4">
      {all.map(({ persona, words }) => <li key={persona.id} className="flex items-start gap-3"><Badge person={persona} size={28} /><div className="min-w-0 [overflow-wrap:anywhere]">{words}<Note>{persona.name}</Note></div></li>)}
    </ul>
  );
}
function Marks({ s, of }: { s: SheetText["sheets"][number]; of: number }) {
  const all = [["bad", s.bad], ["good", s.saw - s.bad], ["mid", of - s.saw]] as const;
  return of > MARKS
    ? <span aria-hidden className="flex h-2 w-24 overflow-hidden rounded-full">{all.map(([tone, n]) => <span key={tone} className={TONES[tone]} style={{ width: `${(n / of) * 100}%` }} />)}</span>
    : <span aria-hidden className="flex flex-wrap gap-1">{all.flatMap(([tone, n]) => Array.from({ length: n }, (_, i) => <Dot key={`${tone}${i}`} tone={tone} />))}</span>;
}
/** A slide or a page. One that someone left on opens the replay there. */
function Sheet({ s, one, of, open }: { s: SheetText["sheets"][number]; one: string; of: number; open?: Open }) {
  const look = "flex min-h-11 w-full flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 text-left", step = open && s.step;
  const inside = <>
    <span className="min-w-0 flex-1 basis-48 [overflow-wrap:anywhere]">{one} {s.n}{s.title && <>: <bdi>{s.title}</bdi></>}</span>
    <Marks s={s} of={of} />
    <span data-figures className="flex w-64 shrink-0 items-center gap-2 text-fg-2 tabular-nums"><span className="min-w-0 flex-1">{s.says}{s.bad > 0 && <span className="sr-only">, {s.bad} {BAD_THERE.toLowerCase()}</span>}</span><span className="w-3 shrink-0">{step && <><span className="sr-only">. Watch someone leave here</span><Icon name="chevron-right" size={12} /></>}</span></span>
  </>;
  return <li>{step ? <button type="button" onClick={() => open!(step.visitor, step.step)} className={cx(look, "rounded-card hover:bg-hover")}>{inside}</button> : <div className={look}>{inside}</div>}</li>;
}
/** The most rows a long file starts with. */
const FIRST = 12;
type Rows = { sheets: SheetText; open?: Open };
const Sheets = ({ sheets, open, rows = sheets.sheets }: Rows & { rows?: SheetText["sheets"] }) => <ol className={LIST}>{rows.map((s) => <Sheet key={s.n} s={s} one={sheets.one === "slide" ? "Slide" : "Page"} of={sheets.readers} open={open} />)}</ol>;
/** The first rows of a long file and every later one with trouble, until all are asked for. */
function LongSheets({ sheets, open }: Rows) {
  const [all, setAll] = useState(false), rows = sheets.sheets.filter((s) => all || s.n <= FIRST || s.bad > 0 || s.leftHere > 0);
  return <><Sheets sheets={sheets} open={open} rows={rows} />{rows.length < sheets.sheets.length && <Button className="self-start" onClick={() => setAll(true)}>Show all {sheets.sheets.length} {sheets.one}s</Button>}</>;
}
function Seats({ run }: { run: Run }) {
  const seats = committee(run) ?? [], unseated = unseatedNote(run);
  return seats.length > 0 && (
    <div className="flex flex-col gap-3 pt-3">
      <h3 className="font-semibold">What each seat at the table worried about</h3>
      {seats.map((s) => (
        <div key={s.seat} className="flex flex-col gap-2">
          <h4 className="text-meta text-fg-2">{SEATS[s.seat]}</h4>
          <Said all={s.worries.length ? s.worries.map((w) => ({ persona: w.persona, words: <p><bdi>“{w.text}”</bdi></p> })) : s.people.map((persona) => ({ persona, words: <p>Named no worry.</p> }))} />
        </div>
      ))}
      {unseated && <Note>{unseated}</Note>}
    </div>
  );
}

/** One card, by the kind of document. The hero above says what simulated people can't tell. Without `open` (a report that has no replays) no row is a button. Nothing for other tests, and when nobody finished. */
export function DocCard({ run, open }: { run: Run; open?: Open }) {
  const sheets = sheetText(run), glance = glanceText(run), board = boardText(run, "climbOS");
  if (sheets) {
    const of = sheets.readers, key = [["good", "Saw it"], ...(sheets.sheets.some((s) => s.bad) ? [["bad", BAD_THERE] as const] : []), ["mid", "Didn’t see it"]] as [keyof typeof TONES, string][];
    return (
      <Frame title={sheets.heading} note={sheets.note}>
        {sheets.stuck && <Finding>{sheets.stuck}</Finding>}
        {sheets.sheets.length > FIRST ? <LongSheets sheets={sheets} open={open} /> : <Sheets sheets={sheets} open={open} />}
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-meta text-fg-2">{key.map(([tone, says]) => <li key={tone} className="flex items-center gap-1.5"><Dot tone={tone} />{says}</li>)}</ul>
        <Lines all={outOf([[sheets.last, sheets.finished], [sheets.opened, sheets.list]], of)} />
        {sheets.notes.map((n) => <Note key={n}>{n}</Note>)}
        <Seats run={run} />
      </Frame>
    );
  }
  if (glance) {
    const points = remembered(run);
    return (
      <Frame title={glance.heading} note={glance.note}>
        {points.length > 0 && <>
          <h3 className="font-semibold">Who remembered each point</h3>
          <ul className={LIST}>{points.map((p, i) => (
            <li key={i} className="flex min-h-11 flex-col gap-2 px-4 py-2">
              <span className="flex items-baseline justify-between gap-4"><span className="min-w-0 [overflow-wrap:anywhere]">{p.point}</span><span className="shrink-0 text-fg-2 tabular-nums">{p.people.length} of {glance.readers}</span></span>
              {p.people.length > 0 && <span className="flex flex-wrap gap-x-4 gap-y-1.5 text-meta text-fg-2">{p.people.map((x) => <Face key={x.id} person={x} />)}</span>}
            </li>
          ))}</ul>
          <Note>{REMEMBERED_HOW}</Note>
          <h3 className="font-semibold">What they said</h3>
        </>}
        <Said all={glance.said.map((s) => ({ persona: s.persona, words: <>
          {s.purpose && <p><bdi>“{s.purpose}”</bdi></p>}
          {s.items.length > 0 && <p className="text-fg-2">Remembered: {s.items.map((x, i) => <Fragment key={i}>{i > 0 && ", "}<bdi>“{x}”</bdi></Fragment>)}</p>}
          {!s.purpose && !s.items.length && <p>Nothing stuck</p>}
        </> }))} />
        {glance.notes.map((n) => <Note key={n}>{n}</Note>)}
      </Frame>
    );
  }
  if (!board) return null;
  return (
    <Frame title={board.heading} note={board.note}>
      {board.nobody && (board.finding ? <Finding>{board.nobody}</Finding> : <p className="font-semibold">{board.nobody}</p>)}
      <Lines all={outOf(board.counts, board.of)} />
      {board.applicants.length > 0 && <>
        <h3 className="pt-3 font-semibold">Who would apply</h3>
        <ul className={LIST}>{board.applicants.map((a) => <li key={a.persona.id} className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2"><Face person={a.persona}><span className="text-fg-2">, {a.persona.occupation}</span></Face><span className="text-fg-2">{title("intent", a.intent)}</span></li>)}</ul>
        {board.listed && <Note>{board.listed}</Note>}
      </>}
      {board.notes.map((n) => <Note key={n}>{n}</Note>)}
    </Frame>
  );
}
