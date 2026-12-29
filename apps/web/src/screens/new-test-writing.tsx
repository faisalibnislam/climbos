"use client";
// The New test form for a novel, a script, a video script or an article: the text from a file or pasted, its chapters or scenes as a list, how people first meet it, and up to two more versions.
// The text is read and kept in this browser (lib/works.ts). What a start stores is made in lib/writing-draft.ts.
import type { WritingForm as Form } from "@climbos/engine";
import { useEffect, useRef, useState } from "react";
import { call, refresh, useAct, useData } from "@/lib/call";
import { plural } from "@/lib/format";
import { genresOf, lookOf } from "@/lib/first-look";
import { versionsOf } from "@/lib/social-draft";
import { seedOf } from "@/lib/writing-draft";
import { formOf, isWriting, kindOfWork, MOST_LINE, MOST_TITLE, type WritingType } from "@/lib/writing-words";
import { addCover, addWork, clearWork, dropWork, findAgain, joinPart, keepWorks, keptWorks, laidOut, newWork, partSaid, placeOf, removeCover, renamePart, splitPart, splitsOf, typeWork, useWorks, workOf, type KeptWork, type Ready, type Work } from "@/lib/works";
import { FileDrop } from "@/ui/file-drop";
import { Button, Card, Check, Confirm, cx, Field, Icon, IconButton, Menu, Notice, Segmented, segmentTo, Select, Share, Sheet, TextArea, Waiting } from "@/ui/kit";
import { draft, type App, type Draft, type DraftSubject, useApp } from "./app";
import { Labelled } from "./new-test-ad";
import { edits, NO_HEIC, PICTURES, Versions, type FormProps } from "./new-test-parts";
import { Disclosure } from "./new-test-steps";
import { pageOf } from "./new-test-types";

type TeamId = App["team"];
const Note = ({ children, tone }: { children: React.ReactNode; tone?: "amber" }) => <p className={cx("text-meta", tone === "amber" ? "text-amber" : "text-fg-2")}>{children}</p>;
const count = (n: number) => n.toLocaleString("en-US"), wordsSaid = (n: number) => `${count(n)} ${n === 1 ? "word" : "words"}`;
/** Enter finishes a small field and never goes on to the next step. */
const onEnter = (done: () => void) => (e: React.KeyboardEvent) => { if (e.key === "Enter") { e.preventDefault(); done(); } };

const FORMS: Record<Form, { title: string; /** What its fields are called. */ name: string; named: string; line: string; lined: string; cover?: string; /** One of it, and several, in “seven made-up ones”. */ others: string }> = {
  novel: { title: "Novel", name: "Title", named: "Such as Salt Road", line: "Line on the cover", lined: "Such as Two sisters, one lorry", cover: "Cover", others: "books" },
  shortStory: { title: "Short story", name: "Title", named: "Such as The Yard", line: "One line about it", lined: "Such as A lorry leaves and nobody asks where", cover: "Cover", others: "books" },
  children: { title: "Children’s story", name: "Title", named: "Such as Bear Learns to Whistle", line: "Line on the cover", lined: "Such as It takes a very long time", cover: "Cover", others: "books" },
  film: { title: "Film", name: "Title", named: "Such as Salt Road", line: "What it is about, in one line", lined: "Such as Two sisters take the wrong lorry", cover: "Poster", others: "films" },
  tv: { title: "TV", name: "Title", named: "Such as Salt Road", line: "What it is about, in one line", lined: "Such as A village learns who sold the bridge", cover: "Poster", others: "series" },
  stage: { title: "Stage", name: "Title", named: "Such as Salt Road", line: "What it is about, in one line", lined: "Such as Three people wait for a ferry", cover: "Poster", others: "plays" },
  video: { title: "Video", name: "Title", named: "Such as Five dinners in an hour", line: "Line under the title", lined: "Such as One pan, no oven", cover: "Thumbnail", others: "videos" },
  podcast: { title: "Podcast", name: "Title of the episode", named: "Such as The night bakers", line: "What it is about, in one line", lined: "Such as Who is awake at four in the morning", cover: "Cover picture", others: "episodes" },
  ad: { title: "Ad", name: "Name of this test", named: "Such as Spring ad", line: "", lined: "", others: "" },
  speech: { title: "Speech", name: "Name of this test", named: "Such as Toast for Tom", line: "The occasion", lined: "Such as My sister’s wedding, after dinner", others: "" },
  article: { title: "Article", name: "Headline", named: "Such as The town that turned off its lights", line: "Line under the headline", lined: "Such as What happened in the first month", others: "headlines" },
  essay: { title: "Essay", name: "Title", named: "Such as In praise of slow trains", line: "Line under the title", lined: "Such as You see more than you planned to", others: "titles" },
  post: { title: "Post", name: "Title", named: "Such as What I got wrong about hiring", line: "Line under the title", lined: "Such as Three mistakes in one year", others: "posts" },
};
/** What the parts of a text are called. */
const PARTS: Record<WritingType, [one: string, many: string]> = { story: ["chapter", "chapters"], script: ["scene", "scenes"], videoScript: ["section", "sections"], article: ["section", "sections"], speech: ["part", "parts"] };
const FILES = [".docx", ".pdf", ".epub", ".fdx", ".fountain", ".md", ".txt"], LIMITS = "Word, PDF, EPUB, Final Draft, Fountain, Markdown or plain text, up to 25 MB";
/** How many parts are listed before the rest is asked for. */
const LISTED = 8;

/** Where one part is split: before the paragraph the person picks. */
function SplitSheet({ title, text, unit, onSplit, onClose }: { title: string; text: string; unit: string; onSplit: (at: number) => void; onClose: () => void }) {
  const [all] = useState(() => splitsOf(text)), [at, setAt] = useState<number | null>(null), [shown, setShown] = useState(60), refs = useRef<(HTMLButtonElement | null)[]>([]), here = all.slice(0, shown), on = here.findIndex((p) => p.at === at);
  // One stop for the Tab key, and the arrows move in it: a chapter can have hundreds of paragraphs.
  const move = (e: React.KeyboardEvent) => { const to = on < 0 && /^Arrow(?:Up|Left)$/.test(e.key) ? here.length - 1 : segmentTo(e.key, on, here.length); if (to === null) return; e.preventDefault(); setAt(here[to]!.at); refs.current[to]?.focus(); };
  return (
    <Sheet open title={`Split ${title || `this ${unit}`}`} width="max-w-[620px]" onClose={onClose} onSubmit={() => at !== null && onSplit(at)} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={at === null}>Split here</Button></>}>
      <div className="flex flex-col gap-3">
        <p className="text-fg-2">Choose the paragraph the new {unit} starts with.</p>
        <div role="radiogroup" aria-label={`The first paragraph of the new ${unit}`} className="divide-y divide-line rounded-card border border-line-2">
          {here.map((p, n) => (
            <button key={p.at} ref={(e) => { refs.current[n] = e; }} type="button" role="radio" aria-checked={p.at === at} tabIndex={n === Math.max(on, 0) ? 0 : -1} onKeyDown={move} onClick={() => setAt(p.at)} className={cx("flex w-full items-start gap-2.5 px-3 py-2 text-left first:rounded-t-card last:rounded-b-card", p.at === at ? "bg-lime-soft/60" : "hover:bg-hover")}>
              <span className={cx("mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border", p.at === at ? "border-leaf bg-leaf" : "border-line-3 bg-surface")}>{p.at === at && <span className="size-1.5 rounded-full bg-white" />}</span>
              <span dir="auto" className="line-clamp-2 min-w-0 break-words">{p.says}</span>
            </button>
          ))}
        </div>
        {all.length > shown && <Button className="self-center" onClick={() => setShown(shown + 200)}>Show more</Button>}
      </div>
    </Sheet>
  );
}

/** The chapters or scenes that were found, to rename, join and split. */
function PartList({ work, ready, type, of }: { work: string; ready: Ready; type: WritingType; /** Named in the labels of an added version. */ of: string }) {
  const all = ready.sections, [one, many] = PARTS[type], [open, setOpen] = useState(false), [naming, setNaming] = useState<number | null>(null), [splitting, setSplitting] = useState<number | null>(null), split = splitting === null ? undefined : all[splitting];
  // The field goes away with Enter, so the focus goes back to the button it was opened from. Without that it is lost, and Tab starts at the top of the page.
  const named = (e: React.KeyboardEvent) => onEnter(() => { const row = e.currentTarget.closest("li"); setNaming(null); setTimeout(() => row?.querySelector("button")?.focus()); })(e);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex min-h-7 items-center justify-between gap-3">
        <h3 className="text-ui font-medium">{all.length === 1 ? `No ${many} were found` : plural(all.length, one, many)}</h3>
        {ready.sections !== ready.found && <Button size="small" kind="ghost" onClick={() => findAgain(work)}>Undo my changes</Button>}
      </div>
      <ol aria-label={`The ${many}${of}`} className="divide-y divide-line rounded-card border border-line-2 bg-surface">
        {(open ? all : all.slice(0, LISTED)).map((s, n) => (
          <li key={n} className="flex min-h-11 items-center gap-3 py-1 pl-3 pr-1.5">
            <span aria-hidden className="w-6 shrink-0 text-right tabular-nums text-fg-3">{n + 1}</span>
            {naming === n ? <Field focus label={`Name of ${one} ${n + 1}`} height="h-8" maxLength={120} value={s.title} onChange={(title) => renamePart(work, n, title)} onKeyDown={named} onBlur={() => setNaming(null)} />
              : <span dir="auto" className="min-w-0 flex-1 truncate">{s.title.trim() || `${one.charAt(0).toUpperCase()}${one.slice(1)} ${n + 1}`}</span>}
            <span className="shrink-0 text-meta tabular-nums text-fg-2 @max-[480px]/page:hidden">{wordsSaid(partSaid(s).words)}</span>
            <Menu trigger={<IconButton name="ellipsis" kind="ghost" title={`Change ${one} ${n + 1}`} className="!h-8 !w-8" />} items={[
              { title: "Rename", onClick: () => setNaming(n) }, { title: "Split…", disabled: !partSaid(s).splits, onClick: () => setSplitting(n) },
              ...(all[n + 1] ? [{ title: `Join with the next ${one}`, onClick: () => joinPart(work, n) }] : []),
            ]} />
          </li>
        ))}
      </ol>
      {all.length > LISTED && <Button size="small" kind="ghost" className="self-start" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Show fewer" : `Show all ${count(all.length)} ${many}`}</Button>}
      {split && <SplitSheet title={split.title} text={split.text} unit={one} onClose={() => setSplitting(null)} onSplit={(at) => { splitPart(work, splitting!, at); setSplitting(null); }} />}
    </div>
  );
}

/** What became of the text: being read, refused, or read with what to know about it. */
function TextState({ w, type, form }: { w: Work; type: WritingType; form: Form }) {
  if (w.reading !== undefined) return w.reading > 0.02 ? <Share value={Math.round(w.reading * 100)} text="Reading the text" /> : <Waiting text="Reading the text" />;
  if (w.refused) return <Notice text={w.refused} />;
  if (!w.ready) return null;
  const { words, parts, why } = laidOut(w.ready.sections, type, form), { readers } = kindOfWork(type, form);
  return (
    <div role="status" className="flex flex-col gap-1">
      <p><span className="font-medium">{wordsSaid(words)}.</span>{!why && <span className="text-fg-2"> {readers.charAt(0).toUpperCase() + readers.slice(1)} get it in {parts.length === 1 ? "one part" : `${parts.length} parts, and can stop after any`}.</span>}</p>
      {why && <Notice tone="amber" text={why} />}
      {w.ready.wordless ? <Note tone="amber">{w.ready.wordless === 1 ? "1 page of this PDF has" : `${count(w.ready.wordless)} pages of this PDF have`} no words, such as a picture, so nobody reads {w.ready.wordless === 1 ? "it" : "them"}.</Note> : null}
    </div>
  );
}

type OneProps = { s: DraftSubject & { type: WritingType }; form: Form; /** Named in the labels of an added version, such as “ of version B”. */ of?: string; change: (part: Partial<DraftSubject>) => void };
/** The text itself: a file or what was pasted, and the parts found in it. */
function TextOf({ s, form, of = "", change }: OneProps) {
  const w = workOf(s.work), [paste, setPaste] = useState(w.typed !== undefined), key = () => { if (s.work) return s.work; const made = newWork(); change({ work: made }); return made; };
  const file = !paste && w.name !== "", filled = useRef(w.ready?.found);
  // The first line of an article is its headline, unless one was typed.
  useEffect(() => {
    const found = w.ready?.found;
    if (!found || found === filled.current) return;
    filled.current = found;
    const first = found[0]!.text.trim().split("\n")[0]!.replace(/^#+\s*/, "").trim();
    if (s.type === "article" && !s.title.trim() && first.length <= 150) change({ title: first });
  });
  return (
    <div className="flex flex-col gap-3">
      <Segmented<"file" | "paste"> label={`How to add the text${of}`} value={paste ? "paste" : "file"} options={[{ id: "file", title: "Add a file" }, { id: "paste", title: "Paste the text" }]} onChange={(to) => { if ((to === "paste") !== paste && s.work && (w.name || w.typed)) clearWork(s.work); setPaste(to === "paste"); }} />
      {paste ? <TextArea label={`The text${of}`} rows={8} placeholder="Paste the whole text here." value={w.typed ?? ""} onChange={(typed) => typeWork(key(), typed, s.type, form)} />
        : file ? <div className="flex items-center gap-3 rounded-card border border-line-2 bg-surface py-2 pl-3 pr-1.5"><Icon name="file-lines" size={14} className="shrink-0 text-fg-3" /><span className="min-w-0 flex-1 truncate">{w.name}</span><IconButton name="xmark" kind="ghost" title={`Remove ${w.name}`} className="!h-8 !w-8" onClick={() => clearWork(s.work!)} /></div>
        : <FileDrop one label={`The file${of}`} files={[]} accept={FILES} limits={LIMITS} onRemove={() => {}} onAdd={([f]) => { if (f) void addWork(key(), f, s.type, form); }} />}
      <TextState w={w} type={s.type} form={form} />
      {w.ready && w.reading === undefined && <PartList work={s.work!} ready={w.ready} type={s.type} of={of} />}
    </div>
  );
}

/** The picture people meet it by, small and with a way to take it away. */
function CoverOf({ s, form, of = "", change }: OneProps) {
  const w = workOf(s.work), called = FORMS[form].cover!, [url, setUrl] = useState<string | null>(null), [opening, setOpening] = useState(false);
  useEffect(() => { if (!w.cover) return setUrl(null); const made = URL.createObjectURL(w.cover); setUrl(made); return () => URL.revokeObjectURL(made); }, [w.cover]);
  const add = async (f: File | undefined) => { if (!f) return; let key = s.work; if (!key) { key = newWork(); change({ work: key }); } setOpening(true); await addCover(key, f); setOpening(false); };
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-ui font-medium">{called} (optional)</h3>
      {w.cover ? <div className="flex items-center gap-3 rounded-card border border-line-2 bg-surface p-3">
        {url && <img src={url} alt={`The ${called.toLowerCase()} you added${of}`} className="max-h-24 max-w-32 rounded-chip border border-line-2" />}<span className="min-w-0 flex-1 text-fg-2">Shown among the made-up ones</span><Button onClick={() => removeCover(s.work!)}>Remove</Button>
      </div> : <FileDrop one label={`${called}${of}`} files={[]} accept={PICTURES} limits={`One picture. Without one, climbOS draws a simple one. ${NO_HEIC}`} onRemove={() => {}} onAdd={([f]) => void add(f)} />}
      {opening && <Waiting text="Opening the picture" />}
      {w.coverRefused && <Notice text={w.coverRefused} />}
    </div>
  );
}
/** The title, the line and the cover of one version. */
function AboutOf(p: OneProps) {
  const { s, form, of = "", change } = p, f = FORMS[form], field = (k: string) => (v: string) => change({ fields: { ...s.fields, [k]: v } });
  return <>
    <Labelled title={`${f.name} (optional)`}><Field label={`${f.name}${of}`} placeholder={f.named} maxLength={MOST_TITLE} height="h-10" value={s.title} onChange={(title) => change({ title })} /></Labelled>
    {f.line && <Labelled title={`${f.line} (optional)`}><Field label={`${f.line}${of}`} placeholder={f.lined} maxLength={MOST_LINE} value={s.fields?.line ?? ""} onChange={field("line")} /></Labelled>}
    {f.cover && <CoverOf {...p} />}
  </>;
}
/** What people see first, drawn once the person asks for it. */
export function SeeFirst({ form, title, line, genre, cover, others, team }: { form: string; title: string; line: string; genre?: string; cover?: Blob; /** Several of its kind, in “seven made-up books”. */ others: string; team: TeamId }) {
  const [open, setOpen] = useState(false), [url, setUrl] = useState<string | null>(null), [wrong, setWrong] = useState<string | null>(null);
  useEffect(() => {
    if (!open || !title) return;
    let on = true, made: string | undefined;
    // Not at every letter: a picture takes a moment to draw.
    const t = setTimeout(() => void (async () => {
      const { drawLook } = await import("@/lib/first-look"), picture = cover ? await createImageBitmap(cover) : undefined, [one] = await drawLook(form, { title, line, cover: picture }, { genre, seed: seedOf(team), most: 1 });
      picture?.close();
      if (on && one) { made = URL.createObjectURL(one.file); setWrong(null); setUrl(made); }
    })().catch((e: unknown) => { if (on) setWrong(e instanceof Error ? e.message : "It couldn’t be drawn. Try again."); }), 300);
    return () => { on = false; clearTimeout(t); if (made) URL.revokeObjectURL(made); };
  }, [open, title, line, genre, cover, form, team]);
  return title ? (
    <div className="flex flex-col gap-2">
      <Disclosure title="See what they see first" note={`Yours among seven made-up ${others}`} open={open} onToggle={() => setOpen(!open)} />
      {open && (wrong ? <Notice text={wrong} /> : url ? <img src={url} alt={`“${title}” among seven made-up ${others}`} width={1200} height={960} className="h-auto w-full rounded-card border border-line-2" /> : <Waiting text="Drawing the picture" />)}
    </div>
  ) : null;
}

/** Whether the question was open when this page was first drawn. It stays in sight then, so an answer can be taken back at once. */
const asked = { here: false };
/** Asked once: the person's account remembers it. */
export function MayTest({ what = "texts" }: { /** What the person adds here. The one answer counts for all of it. */ what?: string }) {
  const { data: may } = useData("assets.mayTest", {}), { busy, error, act } = useAct();
  if (may && !may.on) asked.here = true;
  return may && asked.here ? (
    <div data-at="may" className="flex flex-col gap-2 rounded-card border border-line-2 bg-surface px-4 py-2.5">
      <Check label={`I may test the ${what} I add`} note={`I ${what === "texts" ? "wrote" : "made"} them or have permission. Asked once.`} on={may.on} onChange={(on) => { if (!busy) void act(async () => { await call("assets.setMayTest", { on }); refresh("assets.mayTest"); }); }} />
      {busy && <Waiting text="Saving" />}
      {error && <Notice text={error} />}
    </div>
  ) : null;
}

/** The versions of the text shown, as they are kept in this browser. */
const keptOf = (d: Draft): KeptWork[] => { const s = pageOf(d); return s ? [s, ...versionsOf(d)].map((v) => { const { name, typed, ready, cover } = workOf(v.work); return { title: v.title, fields: v.fields ?? {}, name, ...(typed ? { typed } : {}), ...(ready ? { ready } : {}), ...(cover ? { cover } : {}) }; }) : []; };
const back = (type: WritingType, k: KeptWork): DraftSubject => { const { title, fields, ...work } = k; return { type, title, text: "", files: [], fields, work: newWork(work) }; };
/** Keeps the texts in this browser's own database, and brings them back when the page was closed or loaded again. Gives whether they are kept: null until that is known. */
function useKept(d: Draft, set: FormProps["set"], place: string): boolean | null {
  const s = pageOf(d)!, type = s.type as WritingType, changes = useWorks(), [looked, setLooked] = useState(false), [kept, setKept] = useState<boolean | null>(null), more = versionsOf(d), said = JSON.stringify([s.title, s.fields, more.map((v) => [v.title, v.fields])]);
  const first = useRef({ set, skip: Boolean(s.work || (d.again && !d.reloaded)) });
  first.current.set = set;
  useEffect(() => {
    if (first.current.skip) return setLooked(true);
    let on = true;
    void keptWorks(place).then((found) => {
      const now = pageOf(draft.now);
      if (!on) return;
      // Whatever was typed or added meanwhile is newer than what was kept.
      if (found?.length && now?.type === type && !now.work && !now.title.trim()) {
        const [one, ...rest] = found.map((k) => back(type, k));
        first.current.set({ subject: { ...one!, fields: { ...one!.fields, ...now.fields } }, versions: [...(draft.now.versions ?? []).filter((v) => v.type !== type), ...rest], ...(rest.length ? { place: "cloud" as const } : {}) });
      }
      setLooked(true);
    });
    return () => { on = false; };
  }, [place, type]);
  useEffect(() => {
    if (!looked) return;
    const t = setTimeout(() => { if (pageOf(draft.now)?.type === type) void keepWorks(place, keptOf(draft.now)).then(setKept); }, 600);
    return () => clearTimeout(t);
  }, [looked, place, type, said, changes]);
  return kept;
}

/** A novel, a script, a video script or an article. */
function WritingForm({ d, set, team }: FormProps & { team: TeamId }) {
  const { me } = useApp(), s = pageOf(d)! as OneProps["s"], form = formOf(s), f = FORMS[form], { change, field } = edits({ d, set }), place = placeOf(me.id, team, s.type), kept = useKept(d, set, place), [clearing, setClearing] = useState(false);
  const genres = genresOf(form), picked = lookOf(form) !== null, forms = (Object.keys(FORMS) as Form[]).filter((x) => formOf({ type: s.type, fields: { form: x } }) === x), own = workOf(s.work), any = Boolean(own.ready || own.typed || own.cover);
  const clear = () => {
    for (const v of [s, ...versionsOf(d)]) dropWork(v.work);
    set({ subject: { type: s.type, title: "", text: "", files: [], fields: { form } }, versions: (d.versions ?? []).filter((v) => v.type !== s.type) });
    setClearing(false);
  };
  const { readers } = kindOfWork(s.type, form), Readers = readers.charAt(0).toUpperCase() + readers.slice(1);
  return (
    <>
      {forms.length > 1 && <section className="flex flex-col gap-2">
        <h2 className="text-section-title">What is it?</h2>
        <Segmented<Form> label="What it is" value={form} options={forms.map((id) => ({ id, title: FORMS[id].title }))} onChange={(id) => field("form", id, { template: undefined })} />
      </section>}
      <section className="flex flex-col gap-3">
        <h2 className="text-section-title">The text</h2>
        <TextOf s={s} form={form} change={change} />
        <Note>Nothing is sent until you start, and never your file. What was sent is deleted 30 days after the test.</Note>
        <MayTest />
      </section>
      <section className="flex flex-col gap-4">
        <div className="flex flex-col gap-1"><h2 className="text-section-title">{picked ? "How people first meet it" : form === "speech" ? "The occasion" : "Its name"}</h2>
        {picked ? <Note>With a title, {readers} first pick among eight {f.others}.</Note> : <Note>{form === "speech" ? "Listeners know the speaker and the occasion. The name only names the test." : `${Readers} aren’t told it. It names the test in your lists.`}</Note>}</div>
        <AboutOf s={s} form={form} change={change} />
        {form === "speech" && <div className="grid gap-3 sm:grid-cols-2">
          <Labelled title="Who gives it (optional)"><Field label="Who gives it" placeholder="Such as Ann" maxLength={80} value={s.fields?.fromName ?? ""} onChange={(v) => field("fromName", v)} /></Labelled>
          <Labelled title="Who listens (optional)"><Field label="Who listens" placeholder="Such as Both families and old friends" maxLength={200} value={s.fields?.to ?? ""} onChange={(v) => field("to", v)} /></Labelled>
        </div>}
        {genres.length > 1 && <div className="flex min-w-0 flex-col gap-1"><span aria-hidden="true" className="text-ui font-medium">{s.type === "story" || s.type === "script" ? "Genre" : "Topic"} (optional)</span><Select<string> label={s.type === "story" || s.type === "script" ? "Genre" : "Topic"} className="w-full" value={genres.some((g) => g.title === s.fields?.genre) ? s.fields!.genre! : ""} options={["", ...genres.map((g) => g.title)]} title={(g) => g || "Not chosen"} onChange={(g) => field("genre", g)} /><Note>The made-up ones around it are of the same kind.</Note></div>}
        {picked && <SeeFirst form={form} title={s.title.trim()} line={s.fields?.line ?? ""} genre={s.fields?.genre} cover={own.cover} others={f.others} team={team} />}
      </section>
      {any && <div className="flex min-h-7 flex-wrap items-center justify-between gap-x-3 gap-y-1"><Note>{kept === false ? "Kept until you close this page." : "Kept in this browser only, until you start the test."}</Note><Button size="small" kind="ghost" onClick={() => setClearing(true)}>Clear the text</Button></div>}
      <Confirm open={clearing} title="Clear the text?" text="The text and what you typed about it are taken out of this browser. The file on your computer stays as it is." actions={[{ title: "Clear", danger: true, onClick: clear }]} onClose={() => setClearing(false)} />
      <Versions d={d} set={set} note={"The same people get every version."}>
        {(v, n, edit) => { const p: OneProps = { s: v as OneProps["s"], form, of: ` of version ${"BC"[n]}`, change: edit }; return <><TextOf {...p} /><AboutOf {...p} /></>; }}
      </Versions>
    </>
  );
}

/** What each of these is on the New test page: who takes part, what they do under the page's title, and its form. */
export const WRITING_FORMS: Partial<Record<string, { who: string; does: string; Form: (p: FormProps & { team: TeamId }) => React.ReactNode }>> = {
  story: { who: "Who reads", does: "read your story for as long as they want to", Form: WritingForm },
  script: { who: "Who watches", does: "get your script scene by scene", Form: WritingForm },
  videoScript: { who: "Who hears it", does: "hear your script part by part", Form: WritingForm },
  speech: { who: "Who listens", does: "hear your speech once, in order", Form: WritingForm },
  article: { who: "Who reads", does: "read your article for as long as they want to", Form: WritingForm },
};
/** A text in a few words, for the list of what was chosen. */
export function workSaid(s: DraftSubject): string {
  const w = workOf(s.work), name = s.title.trim() || w.name || (w.typed?.trim() ? "Pasted text" : ""), words = w.ready && isWriting(s.type) ? laidOut(w.ready.sections, s.type, formOf(s)).words : 0;
  return words ? `${name}, ${wordsSaid(words)}` : w.refused ? "" : name;
}
/** Takes the started texts out of this browser. */
export function forgetWorks(d: Draft, user: string, team: string) {
  const s = pageOf(d);
  if (!s) return;
  for (const v of [s, ...versionsOf(d)]) dropWork(v.work);
  void keepWorks(placeOf(user, team, s.type), []);
}
