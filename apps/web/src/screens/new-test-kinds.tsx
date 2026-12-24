"use client";
// The New test forms for an email sequence, an app listing, a video, an AI answer, a brand voice and support replies, and the part of the Website form for a
// translated page. What they hold and send is in lib/more-draft.ts. A product email uses the email form (new-test-email.tsx).
import { estimateJob, graphemes, isVideo, KINDS, linesOf, MOST_EXCHANGES, MOST_NEVER, MOST_RIVALS, MOST_RULES, MOST_SHOTS, PIECES, READS, removedLine, SCRUB_NOTE, SERIES, webAddress, type Exchange, type ModelUse, type Piece, type SubjectType } from "@climbos/engine";
import { useEffect, useRef, useState } from "react";
import { call, refresh, useAct } from "@/lib/call";
import { DOLLAR, money } from "@/lib/format";
import { begunOf, cardsOf, daysOf, emailsOf, emptyCard, isHtml, languageOf, listingOf, moved, picturesRead, readersOf, readInto, translatedOf, withDay, withoutEmail } from "@/lib/more-draft";
import { kept, MOST_CATEGORY, MOST_CLIP, MOST_EXCHANGE, MOST_LISTING, MOST_NAMED, MOST_PIECE, MOST_RULE, READERS_EACH, type Kept } from "@/lib/more-words";
import { canRetry } from "@/lib/uploads";
import { Button, Card, cx, Field, IconButton, Meter, Notice, NumberField, Pad, Row, Segmented, Select, Sheet, Switch, TextArea, textLink, Waiting } from "@/ui/kit";
import { draft, type Draft, type DraftFile, type App, type DraftSubject, type Set } from "./app";
import { FromAccount } from "./from-account";
import { Labelled, LinesField } from "./new-test-ad";
import { Count, edits, Files, NO_HEIC, PICTURES, QuickCheck, Templates, Versions, VIDEOS, Website, type FormProps } from "./new-test-parts";
import { LongText } from "./new-test-social";
import { pageOf } from "./new-test-types";

type TeamId = App["team"];
const Note = ({ children }: { children: React.ReactNode }) => <p className="text-meta text-fg-2">{children}</p>;
/** A one-line field of the subject with its name above it. */
function Line({ d, set, k, title, label = title, note, ...p }: Pick<FormProps, "d" | "set"> & { k: string; title: string; label?: string; note?: string } & Partial<Pick<React.ComponentProps<typeof Field>, "placeholder" | "maxLength" | "inputMode">>) {
  const { field } = edits({ d, set });
  return <div className="flex min-w-0 flex-col gap-1"><Labelled title={title}><Field label={label} maxLength={MOST_NAMED} value={pageOf(d)!.fields?.[k] ?? ""} onChange={(v) => field(k, v)} {...p} /></Labelled>{note && <Note>{note}</Note>}</div>;
}
/** A long text with its length once something is typed. */
function Long({ title, label = title, value, most, onChange, rows = 5, placeholder }: { title: string; label?: string; value: string; most: number; onChange: (v: string) => void; rows?: number; placeholder?: string }) {
  const n = graphemes(value.trim());
  return <Labelled title={title} count={n > 0 && <Count n={n} of={most} over={n > most} />}><TextArea label={label} rows={rows} placeholder={placeholder} value={value} onChange={onChange} /></Labelled>;
}

const INBOXES = [{ id: "personal", title: "A personal inbox" }, { id: "work", title: "A work inbox" }] as const;
const EMAIL_FILES = [".eml", "message/rfc822", ".html", ".htm", "text/html"];
/** One email of a sequence: its subject line, its day, and the buttons that move it. */
function EmailRow({ f, n, last, day, before, rename, setDay, move, remove }: { f: DraftFile; n: number; last: boolean; day: number; /** The day of the email ahead of it. */ before: number; rename: (subject: string) => void; setDay: (day: number) => void; move: (by: 1 | -1) => void; remove: () => void }) {
  const small = "!h-7 !w-7";
  return (
    <li className="flex flex-col gap-2.5 px-3 py-3 sm:flex-row sm:items-start sm:gap-3">
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span aria-hidden className="w-4 shrink-0 pt-0.5 text-right tabular-nums text-fg-2">{n + 1}</span>
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          {isHtml(f) && !f.looking ? <Labelled title="Subject line"><Field label={`Subject line of email ${n + 1}`} placeholder="Such as Welcome to Larkfield" maxLength={MOST_NAMED} value={f.subject ?? ""} onChange={rename} /></Labelled>
            : !f.looking && <p dir="auto" className="break-words font-medium">{f.subject || "Its own subject line"}</p>}
          {f.looking ? <Waiting now text="Reading the email" /> : f.id ? <p className="truncate text-meta text-fg-2">{f.name}</p> : <Meter value={Math.round(f.progress * 100)} label={`Uploading ${f.name}`} />}
        </div>
      </div>
      <div className="flex items-center justify-between gap-2 pl-7 sm:pl-0">
        {n === 0 ? <span className="text-meta text-fg-2">The first day</span> : <span className="flex items-center gap-2"><span aria-hidden="true" className="text-meta text-fg-2">Days after the first</span><NumberField label={`Days after the first, email ${n + 1}`} min={before} max={999} value={day} onChange={setDay} className="!w-14" /></span>}
        <span className="flex items-center gap-1">
          <IconButton name="chevron-down" kind="ghost" title={`Move email ${n + 1} up`} className={cx(small, "[&_svg]:rotate-180")} disabled={n === 0} onClick={() => move(-1)} />
          <IconButton name="chevron-down" kind="ghost" title={`Move email ${n + 1} down`} className={small} disabled={last} onClick={() => move(1)} />
          <IconButton name="xmark" kind="ghost" title={`Remove ${f.name}`} className={small} onClick={remove} />
        </span>
      </div>
    </li>
  );
}
/** Three to seven emails, met one day after another in one inbox. */
export function SeriesForm({ d, set, add, remove, retry }: FormProps) {
  const s = pageOf(d)!, all = emailsOf(s), going = all.filter((f) => !f.error), days = daysOf(s), { change, field } = edits({ d, set });
  // From the newest draft: an upload may have moved on since the form was drawn.
  const now = () => { const x = pageOf(draft.now); return x?.type === "sequence" ? x : s; };
  const days_ = (gaps: string, files = now().files) => { const x = now(); change({ files, fields: { ...x.fields, gaps } }); };
  const out = (key: string) => { const x = now(); if (x.files.some((f) => f.key === key && !f.refused)) days_(withoutEmail(x, key)); remove(key); };
  return (
    <>
      <Templates d={d} set={set} note="Sets who gets them and in which inbox. Your emails stay as they are." />
      <section className="flex flex-col gap-4">
        <h2 className="text-section-title">The emails, in the order they are sent</h2>
        <FromAccount type="sequence" set={set} />
        <div className="flex flex-col gap-2">
          <Files label="The emails, in the order they are sent" files={s.files.filter((f) => f.refused || f.error)} accept={EMAIL_FILES} limits={`${SERIES.least} to ${SERIES.most} .eml or .html files, up to 10 MB each`} onAdd={(files) => add(files)} remove={out} retry={retry} />
          {going.length > 0 && <ol aria-label="The emails" className="divide-y divide-line rounded-card border border-line-2 bg-surface">
            {all.map((f, n) => !f.error && <EmailRow key={f.key} f={f} n={n} last={n === all.length - 1} day={days[n]!} before={days[n - 1] ?? 0} remove={() => out(f.key)}
              rename={(subject) => change({ files: now().files.map((x) => (x.key === f.key ? { ...x, subject } : x)) })} setDay={(day) => days_(withDay(now(), n, day))} move={(by) => change({ files: moved(now(), n, by) })} />)}
          </ol>}
          <Note>Each reader gets the emails one day at a time, and stops getting them if they unsubscribe.</Note>
        </div>
        <div className="flex flex-col gap-1.5"><span aria-hidden="true" className="text-ui font-medium">Where they arrive</span><Segmented label="Where they arrive" value={s.fields?.inbox === "work" ? "work" : "personal"} options={[...INBOXES]} onChange={(inbox) => field("inbox", inbox, { template: undefined })} /></div>
        <Labelled title="Name of this sequence (optional)"><Field label="Name of this sequence" placeholder="Such as Welcome emails" maxLength={MOST_NAMED} value={s.title} onChange={(title) => change({ title })} /></Labelled>
        <div className="flex flex-col gap-1">
          <div className="grid gap-3 sm:grid-cols-2">
            <Line d={d} set={set} k="fromName" title="From name (optional)" label="From name" placeholder="Such as Ann at Shop" />
            <Line d={d} set={set} k="fromAddress" title="From address (optional)" label="From address" placeholder="news@shop.com" inputMode="email" />
          </div>
          <Note>An .eml file says who it is from. An .html file doesn’t, so type the address for those.</Note>
        </div>
      </section>
      <Website d={d} set={set} note="The brand the emails are from. Readers never visit it." />
      <QuickCheck d={d} set={set} />
    </>
  );
}

const SHELF_LINE = "climbOS writes seven others so yours sits among them. That is one small charge when the test starts.";
type PageSaid = { refused: string } | { /** It filled a field. */ read?: true; /** A field typed in meanwhile stayed. */ kept?: true };
/** Reads the store page once and puts what it says into the listing's fields that weren't changed meanwhile. A refusal changes nothing, and null means the address changed, so the answer was dropped. */
export async function readPage(team: TeamId, address: string, set: (part: Partial<Draft>) => void): Promise<PageSaid | null> {
  const before = listingOf(draft.now), got = await call("listing.read", { team, address }), now = listingOf(draft.now);
  if (!before || !now || now.fields?.page !== before.fields?.page) return null;
  if ("refused" in got) return { refused: got.refused };
  const { part, filled, kept } = readInto(draft.now, got, before);
  if (part) set(part);
  return { ...(filled ? { read: true } : {}), ...(kept ? { kept: true } : {}) };
}
/** What the form says once a page was read. */
const readLine = ({ read, kept }: { read?: true; kept?: true }) => (read ? `Read from the page${kept ? ", except what you typed meanwhile" : ""}. Check it before you start.` : "What you typed meanwhile was kept.");
/** A small price in words. Under a cent it is never said as nothing. */
export const cents = (dollars: number) => (dollars < 0.01 ? "less than $0.01" : `about ${money(dollars * DOLLAR)}`);
/** The address of a listing, and the button that reads it. */
function ReadPage({ d, set, team }: Pick<FormProps, "d" | "set"> & { team: TeamId }) {
  const s = pageOf(d)!, { field } = edits({ d, set }), address = s.fields?.page ?? "", { busy, error, setError, act } = useAct(), [said, setSaid] = useState<PageSaid | null>(null), pictures = picturesRead(s);
  const read = () => act(async () => { setSaid(null); setSaid(await readPage(team, address, set)); });
  const ready = !busy && webAddress(address) !== null;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-1.5 sm:flex-row sm:items-end sm:gap-2">
        <div className="min-w-0 flex-1"><Labelled title="Link to the listing (optional)"><Field label="Link to the listing" inputMode="url" placeholder="Paste the address of its store page" maxLength={2000} autoCapitalize="none" spellCheck={false} value={address} onChange={(v) => { setSaid(null); setError(null); field("page", v); }} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (ready) void read(); } }} /></Labelled></div>
        <Button onClick={() => void read()} disabled={!ready}>Read from the store page</Button>
      </div>
      {busy ? <Waiting now text="Reading the page…" /> : error ? <Notice text={error} /> : said && "refused" in said ? <Notice tone="amber" text={said.refused} /> : said && <p className="text-meta text-sage">{readLine(said)}</p>}
      {pictures.length > 0 && <div className="flex flex-col gap-1">
        <Note>Its pictures. Download the ones you want and add them below.</Note>
        <ul aria-label="Pictures on the page" className="flex flex-col gap-0.5">{pictures.map((a) => <li key={a} className="flex min-w-0"><a href={a} target="_blank" rel="noreferrer" className={cx(textLink, "truncate text-meta")}>{a}</a></li>)}</ul>
      </div>}
    </div>
  );
}
function ListingForm({ d, set, add, remove, retry, team }: FormProps & { team: TeamId }) {
  const s = pageOf(d)!, { change } = edits({ d, set });
  return (
    <>
      <Templates d={d} set={set} note="Sets who sees it and how. Your listing stays as it is." />
      <section className="flex flex-col gap-4">
        <h2 className="text-section-title">The listing</h2>
        <ReadPage d={d} set={set} team={team} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Labelled title="App name"><Field label="App name" placeholder="Such as Larkfield Meals" maxLength={MOST_NAMED} value={s.title} onChange={(title) => change({ title })} /></Labelled>
          <Line d={d} set={set} k="subtitle" title="Subtitle (optional)" label="Subtitle" placeholder="Such as Plan a week of dinners" />
          <Line d={d} set={set} k="maker" title="Maker (optional)" label="Maker" placeholder="Such as Larkfield Labs" />
          <Line d={d} set={set} k="category" title="Category (optional)" label="Category" placeholder="Such as Food and drink" />
        </div>
        <Line d={d} set={set} k="price" title="Price (optional)" label="Price" placeholder="Such as $2.99" note="Leave it empty for a free app." />
        <Long title="The first lines of the description" value={s.text} most={MOST_LISTING} rows={6} onChange={(text) => change({ text })} />
        <Line d={d} set={set} k="term" title="What people search for (optional)" label="What people search for" placeholder="Such as meal planner" note="The search that brings up the list. Without it, the category is used." />
        <div className="flex flex-col gap-2"><h3 className="text-ui font-medium">Icon</h3><Files label="Icon" one files={s.files.filter((f) => f.icon)} accept={PICTURES} limits={`One picture. ${NO_HEIC}`} onAdd={(files) => add(files, { icon: true })} remove={remove} retry={retry} /></div>
        <div className="flex flex-col gap-2"><h3 className="text-ui font-medium">Screenshots</h3><Files label="Screenshots" files={s.files.filter((f) => !f.icon)} accept={PICTURES} limits={`1 to ${MOST_SHOTS} pictures, in the order they are shown. ${NO_HEIC}`} onAdd={(files) => add(files)} remove={remove} retry={retry} /></div>
        <Note>{SHELF_LINE}</Note>
      </section>
      <Website d={d} set={set} note="The brand the app is from. Nobody visits it." />
      <QuickCheck d={d} set={set} />
    </>
  );
}

/** The title and thumbnail of one version of a video. */
function Cover({ s, version, change, onAdd, remove, retry }: { s: DraftSubject; version?: string; change: (part: Partial<DraftSubject>) => void; onAdd: (files: File[]) => void; remove: (key: string) => void; retry?: (key: string) => void }) {
  const of = version ? ` of ${version}` : "";
  return <>
    <Labelled title="Title"><Field label={`Title${of}`} placeholder="Such as Five dinners in an hour" maxLength={MOST_NAMED} value={s.title} onChange={(title) => change({ title })} /></Labelled>
    <div className="flex flex-col gap-2"><h3 className="text-ui font-medium">Thumbnail</h3><Files label={`Thumbnail${of}`} one files={s.files.filter((f) => !isVideo(f.mime))} accept={PICTURES} limits={`One picture. ${NO_HEIC}`} onAdd={onAdd} remove={remove} retry={retry} /></div>
  </>;
}
function VideoForm({ d, set, add, remove, retry }: FormProps) {
  const s = pageOf(d)!, { change, field } = edits({ d, set });
  return (
    <>
      <Templates d={d} set={set} note="Sets who sees it and how. Your video stays as it is." />
      <section className="flex flex-col gap-4">
        <h2 className="text-section-title">The video</h2>
        <Cover s={s} change={change} onAdd={(files) => add(files)} remove={remove} retry={retry} />
        <Line d={d} set={set} k="channel" title="Channel name (optional)" label="Channel name" placeholder="Such as Larkfield Kitchen" />
        <Line d={d} set={set} k="topic" title="What the channel is about (optional)" label="What the channel is about" placeholder="Such as quick home cooking" note="Used to pick the other videos. Viewers are never told." />
        <div className="flex flex-col gap-2">
          <h3 className="text-ui font-medium">The first 30 seconds (optional)</h3>
          <Files label="The first 30 seconds" one files={s.files.filter((f) => isVideo(f.mime))} accept={VIDEOS} limits="One video, up to 25 MB" onAdd={(files) => add(files)} remove={remove} retry={retry} />
          <Note>An MP4 or MOV of up to 60 seconds. People see still frames, sound off.</Note>
        </div>
        <Line d={d} set={set} k="length" title="Length of the whole video (optional)" label="Length of the whole video" placeholder="Such as 12:30" note="Left empty, no video shows its length." />
        <LongText label="Captions" note="Paste the captions, or the text of an .srt or .vtt file. Viewers read them, since the sound is off." value={s.fields?.captions ?? ""} onChange={(v) => field("captions", v)} />
        <Long title="The first lines of the description (optional)" label="The first lines of the description" value={s.text} most={MOST_CLIP} rows={3} onChange={(text) => change({ text })} />
        <Note>{SHELF_LINE}</Note>
      </section>
      <Website d={d} set={set} note="The brand the channel belongs to. Viewers never visit it." />
      <Versions d={d} set={set} note="Another title or thumbnail. The same people see every version, among the same videos.">
        {(v, n, edit) => <Cover s={v} version={`version ${"BC"[n]}`} change={edit} onAdd={(files) => add(files, { version: n })} remove={remove} retry={retry} />}
      </Versions>
      <QuickCheck d={d} set={set} />
    </>
  );
}
/** An app in a store's list, or a video on a screen of videos. */
export const ShelfForm = (p: FormProps & { team: TeamId }) => (pageOf(p.d)!.type === "appListing" ? <ListingForm {...p} /> : <VideoForm {...p} />);

/** What an AI assistant says when buyers ask. */
export function AnswerForm({ d, set }: FormProps) {
  const s = pageOf(d)!, { change, field } = edits({ d, set });
  return (
    <>
      <Templates d={d} set={set} note="Sets who asks. Your brand and what they ask about stay as typed." />
      <section className="flex flex-col gap-4">
        <h2 className="text-section-title">The question</h2>
        <Labelled title="Your brand’s name"><Field label="Your brand’s name" placeholder="Such as Larkfield" maxLength={MOST_NAMED} value={s.title} onChange={(title) => change({ title })} /></Labelled>
        <Line d={d} set={set} k="category" title="What do buyers ask about?" maxLength={MOST_CATEGORY} placeholder="Such as meal planning apps for families" note="As a buyer would say it, such as “accounting software for freelancers”. Your name is never part of the question." />
        <LinesField title="Competitors to look for (optional)" label="Competitors to look for" rows={3} limit={MOST_NAMED} most={MOST_RIVALS} measure={graphemes} note="One name a line. The report counts who is named." value={s.fields?.rivals ?? ""} onChange={(v) => field("rivals", v)} />
      </section>
      <Website d={d} set={set} note="Your brand’s website. The report checks whether the answers link to it." />
    </>
  );
}
export const ANSWER_LINE = "This shows what Claude answers today, with web search. Other assistants may answer differently, and so may Claude tomorrow.";

/** The company, its rules for writing and the words it never uses. */
function House({ d, set }: Pick<FormProps, "d" | "set">) {
  const { field } = edits({ d, set }), fields = pageOf(d)!.fields ?? {};
  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-section-title">How you write</h2>
      <Line d={d} set={set} k="company" title="Company name (optional)" label="Company name" placeholder="Such as Larkfield" />
      <LinesField title="Your rules (optional)" label="Your rules" limit={MOST_RULE} most={MOST_RULES} measure={graphemes} note="One rule a line, such as “We say you, never customers.” Readers are never told. The report’s writer checks each piece against them." value={fields.rules ?? ""} onChange={(v) => field("rules", v)} />
      <LinesField title="Words you never use (optional)" label="Words you never use" rows={3} limit={MOST_NAMED} most={MOST_NEVER} measure={graphemes} note="One word or phrase a line." value={fields.never ?? ""} onChange={(v) => field("never", v)} />
    </section>
  );
}
/** The cards of a voice or support form, and how one is changed, added or taken away. */
function useCards<T extends "brandVoice" | "support">({ d, set }: Pick<FormProps, "d" | "set">, type: T) {
  const s = pageOf(d)! as DraftSubject & { type: T }, all = cardsOf(s), { field } = edits({ d, set }), keep = (cards: typeof all) => field("cards", JSON.stringify(cards));
  return { all, edit: (n: number, part: Partial<(typeof all)[number]>) => keep(all.map((c, i) => (i === n ? { ...c, ...part } : c))), add: () => keep([...all, emptyCard(type)]), drop: (n: number) => keep(all.filter((_, i) => i !== n)) };
}
/** One card's heading, with a button to take the card away. */
const CardHead = ({ title, onRemove }: { title: string; onRemove?: () => void }) => <div className="flex min-h-7 items-center justify-between gap-3"><h3 className="font-medium">{title}</h3>{onRemove && <IconButton name="xmark" kind="ghost" title={`Remove ${title.toLowerCase()}`} className="!h-7 !w-7" onClick={onRemove} />}</div>;

/** Several pieces of a company's writing, read for a change of voice. */
export function VoiceForm({ d, set }: FormProps) {
  const { all, edit, add, drop } = useCards({ d, set }, "brandVoice");
  return (
    <>
      <Templates d={d} set={set} note="Sets who reads them. Your pieces stay as typed." />
      <section className="flex flex-col gap-3">
        <h2 className="text-section-title">The pieces</h2>
        <Note>Different things you wrote, such as a page, an email and a post.</Note>
        <Card>
          {all.map((p: Piece, n) => (
            <Pad key={n} className="flex flex-col gap-3">
              <CardHead title={`Piece ${n + 1}`} onRemove={all.length > PIECES.least ? () => drop(n) : undefined} />
              <Labelled title="Title (optional)"><Field label={`Title of piece ${n + 1}`} placeholder="Such as Home page" maxLength={MOST_NAMED} value={p.title} onChange={(title) => edit(n, { title })} /></Labelled>
              <Long title="Text" label={`Text of piece ${n + 1}`} value={p.text} most={MOST_PIECE} rows={5} onChange={(text) => edit(n, { text })} />
            </Pad>
          ))}
          <Row title={`${all.length} pieces, up to ${PIECES.most}`}>{all.length < PIECES.most && <Button icon="plus" onClick={add}>Add a piece</Button>}</Row>
        </Card>
      </section>
      <House d={d} set={set} />
      <Website d={d} set={set} note="The brand that wrote them. Readers never visit it." />
      <QuickCheck d={d} set={set} />
    </>
  );
}

/** A value once it has stopped changing for a moment. */
function useSettled(value: string, ms = 300) {
  const [settled, setSettled] = useState(value);
  useEffect(() => { const t = setTimeout(() => setSettled(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return settled;
}
/** What climbOS takes out of an exchange, and how it reads after that. */
function KeptText({ x, n }: { x: Kept; n: number }) {
  const [open, setOpen] = useState(false);
  if (!x.asked && !x.reply) return null;
  const found = Object.values(x.removed).some((k) => k > 0), id = `kept-${n}`;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status" className={cx("text-meta", found ? "text-amber" : "text-fg-2")}>{found ? removedLine(x.removed) : "No personal details found."}</p>
        <Button size="small" kind="ghost" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>{open ? "Hide the preview" : "Preview what is kept"}</Button>
      </div>
      {open && <dl id={id} className="flex flex-col gap-2 rounded-control bg-surface-2 p-3 text-meta">
        {([["The customer", x.asked], ["The reply", x.reply]] as const).map(([title, text]) => <div key={title}><dt className="text-fg-2">{title}</dt><dd dir="auto" className="whitespace-pre-line break-words">{text || "Nothing yet"}</dd></div>)}
      </dl>}
    </div>
  );
}
const FROM = [{ id: "person", title: "Written by a person" }, { id: "bot", title: "Written by a chatbot" }] as const;
/** What customers wrote and what came back, without the personal details climbOS finds. */
export function SupportForm({ d, set }: FormProps) {
  const s = pageOf(d)!, fields = s.fields ?? {}, { field } = edits({ d, set }), { all, edit, add, drop } = useCards({ d, set }, "support");
  // All of them at once, a moment after the typing stops: a name found in one exchange is taken out of every other.
  const [cards, company] = JSON.parse(useSettled(JSON.stringify([all, fields.company ?? ""]))) as [Exchange[], string], shown = kept(cards, company);
  return (
    <>
      <Templates d={d} set={set} note="Sets who reads the replies. Your exchanges stay as typed." />
      <section className="flex flex-col gap-3">
        <h2 className="text-section-title">The replies</h2>
        <div className="flex flex-col gap-1.5"><Segmented label="Who wrote the replies" value={fields.from === "bot" ? "bot" : "person"} options={[...FROM]} onChange={(from) => field("from", from)} /><Note>Readers aren’t told which.</Note></div>
        <Card>
          {all.map((x: Exchange, n) => (
            <Pad key={n} className="flex flex-col gap-3">
              <CardHead title={`Exchange ${n + 1}`} onRemove={all.length > 1 ? () => drop(n) : undefined} />
              <Labelled title="What the customer wrote"><TextArea label={`What the customer wrote, exchange ${n + 1}`} rows={3} value={x.asked} onChange={(asked) => edit(n, { asked })} /></Labelled>
              <Long title="The reply" label={`The reply, exchange ${n + 1}`} value={x.reply} most={MOST_EXCHANGE} rows={4} onChange={(reply) => edit(n, { reply })} />
              {shown[n] && <KeptText x={shown[n]} n={n} />}
            </Pad>
          ))}
          <Row title={`${all.length} ${all.length === 1 ? "exchange" : "exchanges"}, up to ${MOST_EXCHANGES}`}>{all.length < MOST_EXCHANGES && <Button icon="plus" onClick={add}>Add an exchange</Button>}</Row>
        </Card>
        <Note>{SCRUB_NOTE}</Note>
      </section>
      <House d={d} set={set} />
      <Website d={d} set={set} note="The brand that replied. Customers never visit it." />
    </>
  );
}

/** What each of these is on the New test page: who takes part, what they do under the page's title, and its form. */
export const MORE_FORMS: Partial<Record<SubjectType, { who: string; does: string; Form: (p: FormProps & { team: TeamId }) => React.ReactNode }>> = {
  sequence: { who: "Who gets them", does: "get your emails over several days", Form: SeriesForm },
  appListing: { who: "Who sees it", does: "find your app among others", Form: ShelfForm },
  youtube: { who: "Who sees it", does: "pick from a screen of videos with yours on it", Form: ShelfForm },
  aiAnswer: { who: "Who asks", does: "ask an AI assistant what buyers ask", Form: AnswerForm },
  brandVoice: { who: "Who reads", does: "read several of your pieces", Form: VoiceForm },
  support: { who: "Who reads", does: "read the reply to their question", Form: SupportForm },
};
/** What to know about the number of people, for the types where it isn't free to choose. */
export function peopleNote(d: Draft): string | undefined {
  const s = pageOf(d);
  if (s?.type === "aiAnswer") return "Each person asks their own question. Every question is a paid web search.";
  const n = s?.type === "support" ? begunOf(s).length : 0;
  return n ? `${n} ${n === 1 ? "exchange needs" : "exchanges need"} at least ${n * READERS_EACH} people` : undefined;
}
/** What a start is doing, for the types that take a while. */
export const moreDoing = (type: SubjectType, chat: boolean) => (type === "sequence" ? "Reading the emails. This can take half a minute." : (type === "appListing" || type === "youtube") && !chat ? "Writing the others around it. This can take half a minute." : "Starting the test");

/** For a page in another language: which one, and how many of the group read it as their first. `groups` hold everyone in them. */
export function TranslatedSection({ d, set, groups, team, use, credit }: Pick<FormProps, "d" | "set"> & { groups: Set[]; team: TeamId; use?: ModelUse; /** The team pays with credit, which costs half again. */ credit: boolean }) {
  const t = translatedOf(d), [writes, setWrites] = useState(false), all = groups.flatMap((g) => g.people), n = t?.language ? readersOf(all, t.language).length : 0, title = t?.language ? languageOf(t.language)?.title ?? t.language : "", few = Boolean(t?.language) && groups.some((g) => readersOf(g.people, t!.language).length < 3);
  const put = (part: Partial<NonNullable<Draft["translated"]>>) => set({ translated: { language: "", from: "", ...t, ...part } });
  return (
    <Card>
      <Row title="This page is a translation" note="Read by people whose first language it is"><Switch label="This page is a translation" on={Boolean(t)} onChange={(on) => set({ translated: on ? { language: "", from: "" } : undefined })} /></Row>
      {t && <>
        <Row title="Its language"><Select<string> label="Its language" value={t.language} options={t.language ? READS : ["", ...READS]} title={(id) => { const l = languageOf(id); return l ? `${l.title}, ${l.own}` : "Choose a language"; }} onChange={(language) => put({ language })} /></Row>
        <Pad><Labelled title="Address of the original (optional)"><Field label="Address of the original" inputMode="url" placeholder="example.com" maxLength={2000} autoCapitalize="none" spellCheck={false} value={t.from} onChange={(from) => put({ from })} /></Labelled></Pad>
        {t.language && <Row title={<span className={n < 3 ? "text-amber" : "text-fg-2"}>{n} of the {all.length} people in {groups.length > 1 ? "these groups" : "this group"} read {title} as their first language. Only they take part.</span>}>{few && use && <Button onClick={() => setWrites(true)}>Write people who do</Button>}</Row>}
      </>}
      {writes && t?.language && use && <WriteReaders language={t.language} team={team} cost={estimateJob("people", use, 10) * (credit ? 1.5 : 1)} onClose={() => setWrites(false)} onDone={(id) => { set({ set: id, sets: [] }); setWrites(false); }} />}
    </Card>
  );
}
/** Writes ten people who read a language, once the person has seen what it costs, and uses them as the group. */
function WriteReaders({ language, team, cost, onClose, onDone }: { language: string; team: TeamId; cost: number; onClose: () => void; onDone: (group: string) => void }) {
  const { busy, error, act } = useAct(), title = languageOf(language)!.title, work = useRef<AbortController | null>(null), about = `People who read ${title} as their first language and live where it is spoken`;
  // Written once: a save that fails is tried again with the same people.
  const written = useRef<{ id: string; people: Awaited<ReturnType<typeof write>> } | null>(null);
  const write = async (stop: AbortSignal) => (await call("people.write", { team, audience: about, count: 10 }, stop)).people;
  const start = () => act(async () => {
    const stop = (work.current = new AbortController());
    if (!written.current) written.current = { id: crypto.randomUUID(), people: await write(stop.signal) };
    await call("people.save", { team, id: written.current.id, name: `${title} readers`, about, people: written.current.people });
    refresh("runs.sets", "credits.balance");
    onDone(written.current.id);
  });
  const close = () => { work.current?.abort(); onClose(); };
  return (
    <Sheet open title={`Write people who read ${title}`} onClose={close} onSubmit={() => { if (!busy) void start(); }} footer={<><Button onClick={close}>Cancel</Button><Button kind="primary" type="submit" icon="sparkles" disabled={busy}>{busy ? "Creating…" : "Create 10 people"}</Button></>}>
      <div className="flex flex-col gap-3">
        <p>Claude writes 10 {about.charAt(0).toLowerCase() + about.slice(1)}. They are saved as a group and used for this test.</p>
        <p className="text-fg-2">Estimated cost: {cents(cost)}.</p>
        {busy && <Waiting text="Writing the people. This can take a minute." />}
        {error && <Notice text={error} />}
      </div>
    </Sheet>
  );
}
