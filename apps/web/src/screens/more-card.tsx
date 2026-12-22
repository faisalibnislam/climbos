// What people did in a sequence, on a store's or a video app's shelf, with an AI answer, with pieces of writing and with support replies, at the top of the overview. The engine's `morePart` says the same in an export.
import {
  answerSummary, completed, exchangesOf, FINDING, isFinding, kindOf, languages, leftNote, neverReached, SCRUBBED, scrubbedMarks, seriesSummary, shelfActs, shelfSummary, stoppedByLimit, supportSummary, title, voiceSummary,
  type AnswerSummary, type Persona, type Run, type SeriesSummary, type ShelfSummary, type SupportSummary, type VoiceSummary,
} from "@climbos/engine";
import { plural } from "@/lib/format";
import { cx, Icon } from "@/ui/kit";
import { Frame, Lines, Note, outOf } from "./social-card";
import { Badge } from "./visitors";

/** Opens the replay of a visitor at a step. */
type Open = (visitor: string, step: number) => void;
const LIST = "divide-y divide-line-2 rounded-card border border-line-2", people = (n: number) => (n === 1 ? "1 person" : `${n} people`);
const Finding = ({ children }: { children: string }) => <p><span className="font-semibold">{children}</span> {FINDING}</p>;
const Head = ({ children }: { children: string }) => <h3 className="pt-3 font-semibold">{children}</h3>;
/** People's own words, as words. */
function Said({ all }: { all: { persona: Persona; text: string }[] }) {
  return (
    <ul className="flex flex-col gap-3 rounded-card border border-line-2 p-4">
      {all.map(({ persona, text }, i) => <li key={i} className="flex items-start gap-3"><Badge person={persona} size={28} /><div className="min-w-0 [overflow-wrap:anywhere]"><p><bdi>“{text}”</bdi></p><Note>{persona.name}</Note></div></li>)}
    </ul>
  );
}
/** A longer text behind its own row, drawn as text only: nothing in it can be followed. */
function Reveal({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <details className="group">
      <summary className="flex min-h-8 w-fit cursor-pointer list-none items-center gap-1.5 rounded-chip text-sage [&::-webkit-details-marker]:hidden"><Icon name="chevron-right" size={11} className="group-open:rotate-90" />{name}</summary>
      <div className="mt-1 flex flex-col gap-2 rounded-control bg-surface-2 p-3 [overflow-wrap:anywhere]">{children}</div>
    </details>
  );
}
const Text = ({ children }: { children: string }) => <p dir="auto" className="whitespace-pre-wrap">{children}</p>;

/** An email of a sequence. One that made someone leave the list opens the replay there. */
function Email({ m, of, open }: { m: SeriesSummary["emails"][number]; of: number; open?: Open }) {
  const look = "flex min-h-11 w-full flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 text-left", step = open && m.step;
  const inside = <>
    <span className="min-w-0 flex-1 basis-48 [overflow-wrap:anywhere]">Email {m.n}{m.subject && <>: <bdi>{m.subject}</bdi></>}</span>
    <span className="flex items-center gap-2 text-fg-2 tabular-nums">{m.shown} of {of} were shown it, {m.opened} opened it, {m.stoppedHere} left the list here<span className="w-3 shrink-0">{step && <><span className="sr-only">. Watch someone leave here</span><Icon name="chevron-right" size={12} /></>}</span></span>
  </>;
  return <li>{step ? <button type="button" onClick={() => open!(step.visitor, step.step)} className={cx(look, "rounded-card hover:bg-hover")}>{inside}</button> : <div className={look}>{inside}</div>}</li>;
}
function Series({ s, open }: { s: SeriesSummary; open?: Open }) {
  const of = s.readers;
  return (
    <Frame title="Email by email" note={`Shown to ${plural(of, "reader")}. Each day brought the next email.`}>
      {!s.emails[0]!.opened && <Finding>Nobody opened the first email.</Finding>}
      <ol className={LIST}>{s.emails.map((m) => <Email key={m.n} m={m} of={of} open={open} />)}</ol>
      <Lines all={outOf([["Still on the list at the end", s.stillThere], ...(s.stoppedOpening ? [["Stopped opening, out of patience", s.stoppedOpening] as [string, number]] : [])], of)} />
      {s.cutShort > 0 && <Note>{`The study’s step limit ended ${plural(s.cutShort, "visit")} before the last email. That isn’t giving up, and they didn’t unsubscribe.`}</Note>}
    </Frame>
  );
}

function Shelf({ run, s }: { run: Run; s: ShelfSummary }) {
  const kind = kindOf(run.setup), app = kind.type === "appListing", of = s.people, missed = completed(run).filter((v) => !shelfActs(v).opened), left = leftNote(run);
  // Tests from before screens were followed can't tell who passed over it from who never had it on screen.
  const known = missed.every((v) => v.onScreen !== undefined), halted = missed.filter((v) => stoppedByLimit(run.setup, v)).length;
  const rows: [name: string, n: number][] = [...(known ? [["Passed over it", missed.filter((v) => !neverReached(v)).length] as [string, number]] : []), app ? ["Pressed Get", s.got] : ["Kept watching", s.watched], ["Opened others", s.others]];
  return (
    <Frame title={`What ${kind.readers} did`} note={`Shown to ${plural(of, kind.reader)}. One person can be in several rows.`}>
      {!s.opened && (isFinding(run) ? <Finding>Nobody opened it.</Finding> : <p className="font-semibold">Nobody opened it.</p>)}
      <dl className={cx(LIST, "px-4")}>
        <div className="flex items-baseline justify-between gap-4 py-2">
          <dt className="min-w-0">Opened it{s.opened > 0 && <span className="block text-meta text-fg-2">Likely too high: its {app ? "icon" : "thumbnail"} is the only real one, among drawings.</span>}</dt>
          <dd className="shrink-0 text-right text-fg-2 tabular-nums">{s.opened} of {of}</dd>
        </div>
        {rows.map(([name, n]) => <div key={name} className="flex items-baseline justify-between gap-4 py-2"><dt className="min-w-0">{name}</dt><dd className="shrink-0 text-right text-fg-2 tabular-nums">{n} of {of}</dd></div>)}
      </dl>
      {left && <Note>{left}</Note>}
      {halted > 0 && <Note>{`The study’s step limit ended ${plural(halted, "visit")} before it was opened. That isn’t giving up.`}</Note>}
      <Note>Its place varied from person to person.</Note>
      {run.setup.subject!.fields.shelfBy === "bank" && <Note>The others were climbOS’s plain built-in ones.</Note>}
    </Frame>
  );
}

function Answer({ run, s }: { run: Run; s: AnswerSummary }) {
  // `people` is in the order of the visits that had an answer.
  const given = run.visits.flatMap((v) => run.answers?.[v.id] ?? []), brand = run.setup.subject!.title, of = s.asked, lost = s.leftOut.length, finished = completed(run).length;
  const day = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" }).format(new Date(s.at));
  return (
    <Frame title="What the assistant said" note={`${plural(of + lost, "question")}, ${of === 1 ? "one answer" : `${of} answers`}.${of === finished ? "" : ` ${people(finished)} finished.`}`}>
      {!s.named && <Finding>The assistant never named it.</Finding>}
      <Lines all={[...outOf([[`Named ${brand}`, s.named], ["Named it first", s.first]], of), ...s.rivals.map((r): [string, string] => [`Named ${r.name}`, `${r.answers} of ${of}, first in ${r.first}`]), ...outOf([["Searched the web", s.searched]], of)]} />
      {/* The one place for people without an answer: this line, and their questions at the end of the list below. */}
      {lost > 0 && <Note>{`${lost} of ${people(of + lost)} got no answer. They aren’t counted here.`}</Note>}
      {s.mayMiscount && <Note>{`“${brand}” is also an everyday word, so these counts may be off. Read the answers to be sure.`}</Note>}
      <Head>What each person asked</Head>
      <ul className={LIST}>
        {s.people.map((p, i) => (
          <li key={i} className="flex items-start gap-3 px-4 py-3"><Badge person={p.persona} size={28} />
            <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              <p><bdi>“{p.question}”</bdi></p>
              <Note>{p.named ? `The answer named it${p.intent ? `. Would they look it up? ${title("intent", p.intent)}` : ""}` : "The answer didn’t name it"}</Note>
              <Reveal name="Read the answer"><Text>{given[i]!.answer}</Text>{given[i]!.sources.length > 0 && <Note>{`Sources: ${given[i]!.sources.map((x) => (x.title && x.title !== x.host ? `${x.title} (${x.host})` : x.host)).join(", ")}`}</Note>}</Reveal>
            </div>
          </li>
        ))}
        {s.leftOut.map((p) => <li key={p.persona.id} className="flex items-start gap-3 px-4 py-3"><Badge person={p.persona} size={28} /><div className="min-w-0 flex-1 [overflow-wrap:anywhere]"><p><bdi>“{p.question}”</bdi></p><Note>{p.why}</Note></div></li>)}
      </ul>
      <Note>{`Asked on ${day}. The answers came from ${s.model}.`}</Note>
      <Note>One assistant, one day. Other assistants may answer differently.</Note>
    </Frame>
  );
}

function Voice({ run, s }: { run: Run; s: VoiceSummary }) {
  const of = s.readers, quoted = s.pieces.filter((p) => p.quotes.length), banned = run.audit?.checks.find((c) => c.area === "voice" && c.id === "never" && c.result === "warning");
  return (
    <Frame title="Where the voice changed" note={`Shown to ${plural(of, "customer")}. Counted is who said a piece sounded as if someone else wrote it.`}>
      {!s.heard && <Finding>Nobody heard a change of voice.</Finding>}
      <Lines all={outOf([...s.pieces.map((p): [string, number] => [p.title, p.flagged]), ...(s.unplaced ? [["Heard a change, but not in a piece we could place", s.unplaced] as [string, number]] : [])], of)} />
      {quoted.length > 0 && <Head>What sounded least like the rest</Head>}
      {quoted.map((p, i) => <div key={i} className="flex flex-col gap-2"><h4 className="text-meta text-fg-2 [overflow-wrap:anywhere]">{p.title}</h4><Said all={p.quotes} /></div>)}
      {s.words.length > 0 && <><Head>What they said that fits no piece</Head><Said all={s.words} /></>}
      {banned && <><Head>Words you never use</Head><div className="flex flex-col gap-2 rounded-card border border-line-2 p-4 [overflow-wrap:anywhere]"><p>{banned.detail}</p>{banned.examples.map((x, i) => <Note key={i}>{x}</Note>)}</div></>}
    </Frame>
  );
}

function Support({ run, s }: { run: Run; s: SupportSummary }) {
  const talks = exchangesOf(run.setup.subject!.text ?? "");
  return (
    <Frame title="Reply by reply" note={`Shown to ${plural(completed(run).length, "customer")}. Each read one reply.`}>
      {scrubbedMarks(run) && <Note>{SCRUBBED}</Note>}
      {s.exchanges.map((x) => {
        const unsure = x.readers - x.solved - x.partly - x.not, talk = talks[x.n - 1]!;
        return (
          <div key={x.n} className="flex flex-col gap-2 pt-3">
            <h3 className="font-semibold">Reply {x.n}</h3>
            <Reveal name="Read the exchange"><Note>The customer wrote</Note><Text>{talk.asked}</Text><Note>The reply</Note><Text>{talk.reply}</Text></Reveal>
            {x.tone === null ? <p>Too few read it to say.</p> : <>
              <Lines all={outOf([["Solved their problem", x.solved], ["Solved part of it", x.partly], ["Didn’t solve it", x.not], ...(unsure ? [["Couldn’t say", unsure] as [string, number]] : [])], x.readers)} />
              <Note>{`Trust in who wrote it: ${Math.round(x.tone * 10) / 10} of 5.`}</Note>
            </>}
            {x.worries.length > 0 && <Said all={x.worries} />}
          </div>
        );
      })}
    </Frame>
  );
}

/** One card, by the kind of test. The hero above says what simulated people can't tell. Without `open` (a report that has no replays) no row is a button. Nothing for other tests, and when nobody finished. */
export function MoreCard({ run, open }: { run: Run; open?: Open }) {
  if (!completed(run).length) return null;
  const series = seriesSummary(run), shelf = shelfSummary(run), answer = answerSummary(run), voice = voiceSummary(run), support = supportSummary(run);
  return series?.emails.length ? <Series s={series} open={open} /> : shelf ? <Shelf run={run} s={shelf} /> : answer ? <Answer run={run} s={answer} /> : voice?.pieces.length ? <Voice run={run} s={voice} /> : support?.exchanges.length ? <Support run={run} s={support} /> : null;
}

/** Who read a translated website, for right under the verdict. Nothing for other tests. */
export function TranslatedLine({ run }: { run: Run }) {
  const { translated } = run.setup, language = translated && languages.find((l) => l.id === translated.language)?.title.replace(/ \(.*/, ""), n = completed(run).length;
  return language && n > 0 ? <p className="mt-4 text-fg-2">{`Read by ${people(n)} whose first language is ${language}.`}</p> : null;
}
