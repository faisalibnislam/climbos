"use client";
// The New test form for a video, a song, a podcast or audiobook, and an audio ad: the file, prepared right here as soon as it is added, or a link to YouTube; what is said about it; and up to two more versions.
// What goes on with the file is in lib/media.ts, and what a start stores in lib/media-draft.ts.
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { partsAhead } from "@climbos/engine/media";
import { useData } from "@/lib/call";
import { genresOf, lookOf } from "@/lib/first-look";
import { plural } from "@/lib/format";
import { addCover, addMedia, allowSending, backFrom, clearMedia, dropMedia, isBusy, isSent, isStale, keptOf, mediaOf, newMedia, removeCover, sendAgain, typeLink, useMedia } from "@/lib/media";
import { byLink, typedLength } from "@/lib/media-draft";
import { ASKS, isMedia, kindOfMedia, lengthSaid, mediaForm, metAs, MOST_MINUTES, mostOf, NO_LINKS, NOT_NOW, thingOf, typedOf, type MediaForm as Form, type MediaKind } from "@/lib/media-words";
import { versionsOf } from "@/lib/social-draft";
import { keepWorks, keptWorks, placeOf, type KeptWork } from "@/lib/works";
import { MOST_TITLE } from "@/lib/writing-words";
import { FileDrop } from "@/ui/file-drop";
import { Button, Confirm, cx, Field, Icon, IconButton, Meter, Notice, NumberField, Segmented, Select, Waiting } from "@/ui/kit";
import { draft, type App, type Draft, type DraftSubject, useApp } from "./app";
import { Labelled } from "./new-test-ad";
import { edits, NO_HEIC, PICTURES, Versions, type FormProps } from "./new-test-parts";
import { pageOf } from "./new-test-types";
import { MayTest, SeeFirst } from "./new-test-writing";

type TeamId = App["team"];
const Note = ({ children, tone }: { children: React.ReactNode; tone?: "amber" }) => <p className={cx("text-meta", tone === "amber" ? "text-amber" : "text-fg-2")}>{children}</p>;
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

type Words = { title: string; /** What its title is called. */ name: string; named: string; /** What the title does. */ told: string; cover?: string; /** Several of them, in “seven made-up ones”. */ others?: string; /** Another example of its line than a video’s. */ lined?: string };
const UNTOLD = "aren’t told it. It names the test in your lists.";
const FORMS: Record<Form, Words> = {
  youtube: { title: "YouTube video", name: "Title", named: "Such as Five dinners in one hour", told: "", cover: "Thumbnail", others: "videos" },
  short: { title: "Short", name: "Name of this test", named: "Such as Five dinners, first cut", told: UNTOLD },
  other: { title: "Other video", name: "Title", named: "Such as How we make our bread", told: "get it as a video that somebody sent them." },
  vocals: { title: "With vocals", name: "Title", named: "Such as Kitchen Light", told: "", cover: "Cover", others: "songs" },
  instrumental: { title: "Instrumental", name: "Title", named: "Such as Early Ferry", told: "", cover: "Cover", others: "pieces" },
  episode: { title: "Podcast episode", name: "Title of the episode", named: "Such as The night bakers", told: "", cover: "Cover", others: "episodes", lined: "Such as Who is awake at four in the morning" },
  chapter: { title: "Audiobook chapter", name: "Name of the chapter", named: "Such as Chapter 1", told: "", cover: "Cover of the book", others: "audiobooks", lined: "Such as Two sisters, one lorry" },
  jingle: { title: "Jingle", name: "Name of this test", named: "Such as Spring jingle", told: UNTOLD }, voiceover: { title: "Voice-over", name: "Name of this test", named: "Such as Radio spot, voice B", told: UNTOLD }, ad: { title: "Whole ad", name: "Name of this test", named: "Such as Spring ad", told: UNTOLD },
};
/** What else is typed: its name, an example, and for whom it is. */
const FIELDS: Record<"line" | "artist" | "show" | "book" | "brand", { name: string; named: string; note?: string; must?: true }> = {
  line: { name: "Line under the title", named: "Such as One pan, no oven" }, artist: { name: "Artist", named: "Such as Ana Reyes" }, show: { name: "Name of the show", named: "Such as Up Early" }, book: { name: "Name of the book", named: "Such as Salt Road" },
  brand: { name: "Whose ad is it?", named: "Such as Tidy Pots", note: "They aren’t told. At the end they say whose ad it was.", must: true },
};
const HEADING: Record<MediaKind, string> = { video: "The video", song: "The song", spoken: "The recording", audioAd: "The ad" };
const FILMS = ["video/*", ".mp4", ".mov", ".webm", ".mkv", ".m4v"], SOUNDS = ["audio/*", ".mp3", ".m4a", ".wav", ".flac", ".ogg", ".aac", "video/*"];
const LIMITS = { film: `MP4, MOV or WebM, up to ${MOST_MINUTES} minutes`, sound: `MP3, M4A, WAV or a video with sound, up to ${MOST_MINUTES} minutes` };
const topicOf = (form: Form) => (lookOf(form) === "songs" ? "What the playlist is for" : lookOf(form) === "books" ? "Genre" : "Topic");

type OneProps = { s: DraftSubject & { type: MediaKind }; form: Form; team: TeamId; /** Named in the labels of an added version, such as “ of version B”. */ of?: string; change: (part: Partial<DraftSubject>) => void };
const keyIn = ({ s, change }: Pick<OneProps, "s" | "change">) => { if (s.work) return s.work; const work = newMedia(); change({ work }); return work; };

/** A picture kept in the browser, as an address the page can show. */
function useUrl(blob: Blob | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => { if (!blob) return setUrl(null); const made = URL.createObjectURL(blob); setUrl(made); return () => URL.revokeObjectURL(made); }, [blob]);
  return url;
}

/** What becomes of a file: prepared here, then sent in small pieces. One thing is said at a time. */
function FileState({ s, form, of = "" }: OneProps) {
  const m = mediaOf(s.work), key = s.work!, what = thingOf(s.type), { readers } = kindOfMedia(s.type, form);
  if (m.refused) return <Notice text={m.refused} />;
  if (m.waits) return <Waiting now text="Waiting until the other file is ready" />;
  if (m.preparing) { const p = Math.round(m.preparing.p * 100); return (
    <div role="status" className="flex flex-col gap-1.5">
      <Meter value={p} label={`Preparing the ${what}${of}`} />
      <div className="flex min-h-7 items-center justify-between gap-3"><Note>{m.preparing.what || "Opening the file"}, {p}%</Note><Button size="small" kind="ghost" onClick={() => clearMedia(key)}>Stop</Button></div>
      <Note>Keep this page open. A long file takes a few minutes.</Note>
    </div>
  ); }
  if (!m.ready) return null;
  const parts = partsAhead(m.ready.seconds, m.ready.stills.map((x) => x.at)).length, late = Math.round(m.ready.missing ?? 0);
  return (
    <div role="status" className="flex flex-col gap-2">
      <p><span className="font-medium">{lengthSaid(m.ready.seconds)}.</span> <span className="text-fg-2">{capital(readers)} get it in {parts === 1 ? "one part" : `${parts} parts, and can stop after any`}.</span></p>
      {late > 0 && <Note tone="amber">About {late === 1 ? "one second" : `${late.toLocaleString("en-US")} seconds`} of this file can’t be used. Go on with the rest, or choose another file.</Note>}
      {isStale(m) ? <Notice tone="amber" text={`Add the ${what} again. Its copy was kept for a day.`} />
        : m.lost ? <Notice tone="amber" text="There is no connection. Sending goes on by itself." />
        : m.failed ? <Notice text={m.failed}><Button size="small" onClick={() => sendAgain(key)}>Try again</Button></Notice>
        : m.sending !== undefined ? <div className="flex flex-col gap-1.5"><Meter value={Math.round(m.sending * 100)} label={`Sending the ${what}${of}`} /><Note>Sending the small copy, {Math.round(m.sending * 100)}%</Note></div>
        : isSent(m) ? <p className="flex items-center gap-1.5 text-meta text-fg-2"><Icon name="check" size={12} className="text-sage" />The small copy has arrived</p>
        : <Note>It is sent once you have said below that you may test it.</Note>}
    </div>
  );
}
/** The file as one row, with a still of a film. */
function FileRow({ s }: Pick<OneProps, "s">) {
  const m = mediaOf(s.work), url = useUrl(m.ready?.bits.find((b) => b.mime === "image/jpeg")?.blob);
  return (
    <div className="flex items-center gap-3 rounded-card border border-line-2 bg-surface py-2 pl-3 pr-1.5">
      {url ? <img src={url} alt="" className="max-h-12 max-w-20 rounded-chip border border-line-2" /> : <Icon name={s.type === "video" ? "film" : "music"} size={14} className="shrink-0 text-fg-3" />}
      <span className="min-w-0 flex-1 truncate">{m.name}</span><IconButton name="xmark" kind="ghost" title={`Remove ${m.name}`} className="!h-8 !w-8" onClick={() => clearMedia(s.work!)} />
    </div>
  );
}
/** The address of a public video, what YouTube says it is, and how long it is, which YouTube doesn't say. */
function LinkOf(p: OneProps) {
  const { s, team, of = "", change } = p, m = mediaOf(s.work), url = useUrl(m.tube?.picture), link = s.fields?.link ?? "", set = (more: Record<string, string>) => change({ fields: { ...s.fields, ...more } }), number = (v?: string) => (/^\d+$/.test(v ?? "") ? Number(v) : 0);
  // After the page was loaded again the link is there, and what YouTube says of it isn't.
  const asked = useRef({ link, team, key: () => keyIn(p) });
  useEffect(() => { const { link, team, key } = asked.current; if (link.trim() && !mediaOf(s.work).tube) typeLink(team, key(), link, 0); /* Once: later the field itself asks. */ }, [s.work]);
  return (
    <div className="flex flex-col gap-3">
      <Field label={`YouTube link${of}`} inputMode="url" placeholder="youtube.com/watch?v=…" height="h-11" className="text-[15px]" maxLength={2000} autoCapitalize="none" spellCheck={false} value={link} onChange={(v) => { typeLink(team, keyIn(p), v); set({ link: v }); }} />
      {m.asking ? <Waiting text="Looking up the video" /> : m.linkRefused ? <Notice text={m.linkRefused} /> : m.tube && <>
        <div className="flex items-center gap-3 rounded-card border border-line-2 bg-surface p-3">
          {url ? <img src={url} alt="" className="aspect-video w-28 shrink-0 rounded-chip border border-line-2 object-cover" /> : <Icon name="circle-play" size={16} className="shrink-0 text-fg-3" />}
          <span className="min-w-0"><span dir="auto" className="line-clamp-2 break-words font-medium">{m.tube.title || "A YouTube video"}</span>{m.tube.by && <span dir="auto" className="block truncate text-meta text-fg-2">{m.tube.by}</span>}</span>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className="font-medium">How long is it?</span>
          <span className="flex items-center gap-2"><NumberField label={`Minutes${of}`} min={0} max={MOST_MINUTES} value={number(s.fields?.min)} onChange={(n) => set({ min: String(n) })} /><span className="text-fg-2">minutes</span></span>
          <span className="flex items-center gap-2"><NumberField label={`Seconds${of}`} min={0} max={59} value={number(s.fields?.sec)} onChange={(n) => set({ sec: String(n) })} /><span className="text-fg-2">seconds</span></span>
        </div>
        {(typedLength(s.fields) ?? 0) > MOST_MINUTES * 60 && <Note tone="amber">A test takes up to {MOST_MINUTES} minutes, so choose a shorter video.</Note>}
      </>}
      <Note>The file gives a better test, because viewers also get stills from it.</Note>
    </div>
  );
}
/** The thing itself: a file, or for a video also a link. */
function MediaOf(p: OneProps & { links: boolean }) {
  const { s, of = "", team, change, links } = p, m = mediaOf(s.work), linked = byLink(s), film = s.type === "video";
  return (
    <div className="flex flex-col gap-3">
      {film && (links || linked) && <Segmented<"file" | "link"> label={`How to add the video${of}`} value={linked ? "link" : "file"} options={[{ id: "file", title: "Add a file" }, { id: "link", title: "YouTube link" }]} onChange={(from) => change({ fields: { ...s.fields, from } })} />}
      {linked ? links ? <LinkOf {...p} /> : <Notice tone="amber" text={NO_LINKS} /> : <>
        {m.name ? <FileRow s={s} /> : <FileDrop one label={`The file${of}`} files={[]} accept={film ? FILMS : SOUNDS} limits={film ? LIMITS.film : LIMITS.sound} onRemove={() => {}} onAdd={([f]) => { if (f) addMedia(team, keyIn(p), f, s.type); }} />}
        {!m.name && m.gone && <Note tone="amber">Add {m.gone} again. Files aren’t kept in this browser.</Note>}
        <FileState {...p} />
      </>}
    </div>
  );
}

/** The picture people meet it by. A video starts with its own first picture. */
function CoverOf(p: OneProps) {
  const { s, form, of = "" } = p, m = mediaOf(s.work), called = FORMS[form].cover!, shown = m.cover ?? (byLink(s) ? m.tube?.picture : undefined), url = useUrl(shown), [opening, setOpening] = useState(false);
  const add = async (f: File | undefined) => { if (!f) return; const key = keyIn(p); setOpening(true); await addCover(key, f); setOpening(false); };
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-ui font-medium">{called} (optional)</h3>
      {shown ? <div className="flex flex-wrap items-center gap-3 rounded-card border border-line-2 bg-surface p-3">
        {url && <img src={url} alt={`The ${called.toLowerCase()}${of}`} className="max-h-24 max-w-32 rounded-chip border border-line-2" />}
        <span className="min-w-0 flex-1 text-fg-2">{m.own === false ? "The first picture of the video" : m.cover ? "Shown among the made-up ones" : "From YouTube"}</span>
        {(m.own === false || !m.cover) && <><Button onClick={() => input.current?.click()}>Choose another</Button><input ref={input} type="file" accept={PICTURES.join(",")} className="hidden" tabIndex={-1} aria-hidden onChange={(e) => { void add(e.currentTarget.files?.[0]); e.currentTarget.value = ""; }} /></>}
        {m.cover && m.own !== false && <Button onClick={() => removeCover(s.work!)}>Remove</Button>}
      </div> : <FileDrop one label={`${called}${of}`} files={[]} accept={PICTURES} limits={`One picture. Without one, climbOS draws a simple one. ${NO_HEIC}`} onRemove={() => {}} onAdd={([f]) => void add(f)} />}
      {opening && <Waiting text="Opening the picture" />}
      {m.coverRefused && <Notice text={m.coverRefused} />}
    </div>
  );
}
/** What is typed about one version. */
function AboutOf(p: OneProps) {
  const { s, form, of = "", change } = p, f = FORMS[form], tube = byLink(s) ? mediaOf(s.work).tube?.title : undefined, field = (k: string) => (v: string) => change({ fields: { ...s.fields, [k]: v } });
  const typed = ASKS[form].flatMap((k) => (k === "genre" ? [] : [[k, FIELDS[k]] as const])), first = typed.filter(([, x]) => x.must), rest = typed.filter(([, x]) => !x.must);
  const box = ([k, x]: (typeof typed)[number]) => <div key={k} className="flex flex-col gap-1"><Labelled title={x.must ? x.name : `${x.name} (optional)`}><Field label={`${x.name}${of}`} placeholder={(k === "line" && f.lined) || x.named} maxLength={mostOf(k)} height="h-10" value={s.fields?.[k] ?? ""} onChange={field(k)} /></Labelled>{x.note && <Note>{x.note}</Note>}</div>;
  return <>
    {first.map(box)}
    <Labelled title={`${f.name} (optional)`}><Field label={`${f.name}${of}`} placeholder={tube || f.named} maxLength={MOST_TITLE} height="h-10" value={s.title} onChange={(title) => change({ title })} /></Labelled>
    {rest.map(box)}
    {f.cover && <CoverOf {...p} />}
  </>;
}

/** What is kept of the versions shown. The file itself is never among it. */
const kept = (d: Draft): KeptWork[] => { const s = pageOf(d); return s ? [s, ...versionsOf(d)].map((v) => { const m = mediaOf(v.work), any = v.title.trim() || m.name || m.gone || m.cover || Object.entries(v.fields ?? {}).some(([k, x]) => k !== "form" && x.trim()); return { title: v.title, fields: v.fields ?? {}, name: m.name || m.gone || "", ...(m.cover && (m.own !== false || keptOf(m)) ? { cover: m.cover } : {}), ...(any ? { media: keptOf(m) } : {}) }; }) : []; };
const back = (type: MediaKind, k: KeptWork): DraftSubject => ({ type, title: k.title, text: "", files: [], fields: k.fields, work: newMedia(backFrom(k.name, k.media ?? undefined, k.cover)) });
/** Keeps what was typed in this browser's own database, and brings it back when the page was closed or loaded again. */
function useKept(d: Draft, set: FormProps["set"], place: string) {
  const s = pageOf(d)!, type = s.type as MediaKind, changes = useMedia(), [looked, setLooked] = useState(false), said = JSON.stringify([s.title, s.fields, versionsOf(d).map((v) => [v.title, v.fields])]);
  const first = useRef({ set, skip: Boolean(s.work || d.again) });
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
    const t = setTimeout(() => { if (pageOf(draft.now)?.type === type) void keepWorks(place, kept(draft.now)); }, 600);
    return () => clearTimeout(t);
  }, [looked, place, type, said, changes]);
}

/** Asks before this page is left while something is prepared or sent. It goes on elsewhere in the app, and stops with the tab, which only the browser itself can ask about. */
export function LeaveAsks() {
  useMedia();
  const busy = isBusy(), router = useRouter(), [to, setTo] = useState<string | null>(null);
  useEffect(() => {
    if (!busy) return;
    const closing = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    const away = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || (a.target && a.target !== "_self") || a.origin !== window.location.origin || a.pathname === window.location.pathname) return;
      e.preventDefault(); e.stopPropagation();
      setTo(a.pathname + a.search + a.hash);
    };
    window.addEventListener("beforeunload", closing); document.addEventListener("click", away, true);
    return () => { window.removeEventListener("beforeunload", closing); document.removeEventListener("click", away, true); };
  }, [busy]);
  return <Confirm open={to !== null} title="Leave this page?" text="Your file isn’t ready yet. climbOS goes on with it while this tab stays open, and you find it here again." cancel="Stay" actions={[{ title: "Leave", onClick: () => { if (to) router.push(to); } }]} onClose={() => setTo(null)} />;
}

/** A video, a song, a podcast or audiobook, or an audio ad. */
function MediaForm({ d, set, team }: FormProps & { team: TeamId }) {
  const { me } = useApp(), s = pageOf(d)! as OneProps["s"], form = mediaForm(s), f = FORMS[form], { change, field } = edits({ d, set }), [clearing, setClearing] = useState(false), { data: about } = useData("media.about", { team }), { data: may } = useData("assets.mayTest", {});
  useKept(d, set, placeOf(me.id, team, s.type));
  useEffect(() => { if (may) allowSending(may.on); }, [may]);
  const forms = (Object.keys(FORMS) as Form[]).filter((x) => mediaForm({ type: s.type, fields: { form: x } }) === x), genres = genresOf(form), met = metAs(form, s.title.trim(), typedOf(form, s.fields)), m = mediaOf(s.work), linked = byLink(s), title = met.title || (linked ? m.tube?.title ?? "" : ""), any = Boolean(m.name || m.gone || m.cover || s.title.trim() || s.fields?.link);
  const { readers } = kindOfMedia(s.type, form), what = thingOf(s.type), links = about?.links !== false, one = { s, form, team, change };
  const clear = () => {
    for (const v of [s, ...versionsOf(d)]) dropMedia(v.work);
    set({ subject: { type: s.type, title: "", text: "", files: [], fields: { form } }, versions: (d.versions ?? []).filter((v) => v.type !== s.type) });
    setClearing(false);
  };
  return (
    <>
      <LeaveAsks />
      {about?.ready === false && <Notice tone="amber" text={`${NOT_NOW} Try again later.`} />}
      <section className="flex flex-col gap-2">
        <h2 className="text-section-title">What is it?</h2>
        <Segmented<Form> label="What it is" value={form} options={forms.map((id) => ({ id, title: FORMS[id].title }))} onChange={(id) => field("form", id, { template: undefined })} />
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-section-title">{HEADING[s.type]}</h2>
        <MediaOf {...one} links={links} />
        <Note>{linked ? "What climbOS writes down of it is deleted 30 days after the test." : "Your file stays on this computer. Only a small copy of it is sent. That copy is deleted 30 days after the test."}</Note>
        <MayTest what={s.type === "video" ? "videos" : "recordings"} />
      </section>
      <section className="flex flex-col gap-4">
        <div className="flex flex-col gap-1"><h2 className="text-section-title">{f.others ? "How people first meet it" : form === "other" ? "What comes with it" : s.type === "audioAd" ? "What it is for" : "Its name"}</h2>
          <Note>{f.others ? `With ${form === "chapter" ? "the name of the book" : "a title"}, ${readers} first pick among eight ${f.others}.` : s.type === "audioAd" ? "It plays between two songs, and nobody is told what it is." : `${capital(readers)} ${f.told}`}</Note></div>
        <AboutOf {...one} />
        {genres.length > 1 && <div className="flex min-w-0 flex-col gap-1"><span aria-hidden="true" className="text-ui font-medium">{topicOf(form)} (optional)</span><Select<string> label={topicOf(form)} className="w-full" value={genres.some((g) => g.title === s.fields?.genre) ? s.fields!.genre! : ""} options={["", ...genres.map((g) => g.title)]} title={(g) => g || "Not chosen"} onChange={(g) => field("genre", g)} /><Note>The made-up ones around it are of the same kind.</Note></div>}
        {f.others && <SeeFirst form={form} title={title} line={met.line} genre={s.fields?.genre} cover={m.cover ?? (linked ? m.tube?.picture : undefined)} others={f.others} team={team} />}
      </section>
      {any && <div className="flex min-h-7 flex-wrap items-center justify-between gap-x-3 gap-y-1"><Note>Kept in this browser until you start.</Note><Button size="small" kind="ghost" onClick={() => setClearing(true)}>Clear the form</Button></div>}
      <Confirm open={clearing} title="Clear the form?" text={`The ${what} and what you typed about it are taken out. The file on your computer stays as it is.`} actions={[{ title: "Clear", danger: true, onClick: clear }]} onClose={() => setClearing(false)} />
      <Versions d={d} set={set} note="The same people get every version.">
        {(v, n, edit) => { const p: OneProps = { s: v as OneProps["s"], form, team, of: ` of version ${"BC"[n]}`, change: edit }; return <><MediaOf {...p} links={links} /><AboutOf {...p} /></>; }}
      </Versions>
    </>
  );
}

/** What each of these is on the New test page: who takes part, what they do under the page's title, and its form. */
export const MEDIA_PAGES: Partial<Record<string, { who: string; does: string; Form: (p: FormProps & { team: TeamId }) => React.ReactNode }>> = {
  video: { who: "Who watches", does: "watch your video for as long as they want to", Form: MediaForm },
  song: { who: "Who listens", does: "listen to your song until they would skip it", Form: MediaForm },
  spoken: { who: "Who listens", does: "listen for as long as they want to", Form: MediaForm },
  audioAd: { who: "Who hears it", does: "hear your ad between two songs", Form: MediaForm },
};
/** What was added in a few words, for the list of what was chosen. */
export function mediaSaid(s: DraftSubject): string {
  const m = mediaOf(s.work), linked = byLink(s), seconds = linked ? typedLength(s.fields) : m.ready?.seconds, name = s.title.trim() || (linked ? m.tube?.title || "" : m.name);
  return m.refused && !linked ? "" : [name, seconds && name ? lengthSaid(seconds) : ""].filter(Boolean).join(", ");
}
/** Takes what was started out of this browser. */
export function forgetMedia(d: Draft, user: string, team: string) {
  const s = pageOf(d);
  if (!s || !isMedia(s.type)) return;
  for (const v of [s, ...versionsOf(d)]) dropMedia(v.work);
  void keepWorks(placeOf(user, team, s.type), []);
}
/** How many versions there are, in words, for the line about listening. */
export const listeningTo = (versions: number) => (versions > 1 ? `Listening to ${plural(versions, "version")}` : "Listening to it");
