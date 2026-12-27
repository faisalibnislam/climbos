"use client";
// The New test forms for a quick look (a logo, a name, a slogan, a poster, a first screen), an idea or a price list, and a shelf: a package, a listing or a local business among rivals.
// Pictures are made small in this browser as soon as they are added (lib/ideas.ts). What a start draws and stores is in lib/ideas-draft.ts, and what both sides ask of one in lib/idea-words.ts.
import { countWords, MOST_ADDED, MOST_CLOSE, readShelf, type PricePer, type Shelf } from "@climbos/engine";
import { useEffect, useRef, useState } from "react";
import { CURRENCIES, currencyTitle, findCurrency } from "@/lib/currencies";
import { plural } from "@/lib/format";
import { aboutTold, formsOf, IDEA_SIDE, ideasForm, ideaTrouble, isIdeas, isTyped, kindOfIdeas, LOOK_SIDE, MOST_ABOUT, MOST_CLOSE_TEXT, MOST_IDEA_PICTURES, MOST_NAME, MOST_PLANS, MOST_PRICE, MOST_SHELF_LINE, MOST_SLOGAN, MOST_WHAT, MOST_WORDS, SHELF_SIDE, versionsIn as hasVersions, type AnyForm as Form, type IdeaKind } from "@/lib/idea-words";
import { addPictures, backFrom, dropPictures, keptOf, newPictures, picturesOf, removePicture, usePictures } from "@/lib/ideas";
import { byPictures, OWN_MONEY, perOf, shelfPictures, unseenIn, versionsIn, type Version } from "@/lib/ideas-draft";
import { versionsOf } from "@/lib/social-draft";
import { keepWorks, keptWorks, placeOf, type KeptWork } from "@/lib/works";
import { FileDrop } from "@/ui/file-drop";
import { FindSelect } from "@/ui/find-select";
import { Button, Card, Confirm, cx, Field, IconButton, Notice, Pad, Row, Segmented, Select, Share, TextArea, Waiting } from "@/ui/kit";
import { draft, type App, type Draft, type DraftSubject, useApp } from "./app";
import { Labelled } from "./new-test-ad";
import { Count, edits, NO_HEIC, PICTURES, Versions, type FormProps } from "./new-test-parts";
import { Disclosure } from "./new-test-steps";
import { pageOf } from "./new-test-types";
import { MayTest } from "./new-test-writing";

type TeamId = App["team"];
type Subject = DraftSubject & { type: IdeaKind };
const Note = ({ children, tone }: { children: React.ReactNode; tone?: "amber" }) => <p className={cx("text-meta", tone === "amber" ? "text-amber" : "text-fg-2")}>{children}</p>;
const Section = ({ title, note, children, at }: { title: string; note?: React.ReactNode; children: React.ReactNode; at?: string }) => <section data-at={at} className="flex flex-col gap-3"><div className="flex flex-col gap-1"><h2 className="text-section-title">{title}</h2>{note && <Note>{note}</Note>}</div>{children}</section>;
const SHORT = "Nothing is sent until you start, and then only a small copy. It is deleted 30 days after the test.", WORDS = "Nothing is sent until you start.";

const TITLES: Record<Form, string> = { logo: "Logo", name: "Name", slogan: "Slogan", poster: "Poster", screen: "Screen", idea: "Business idea", pricing: "Pricing", packaging: "Package", listing: "Listing", local: "Local business" };
/** What the person may test, in “I may test the … I add”. */
const MINE: Record<Form, string> = { logo: "logos", name: "names", slogan: "slogans", poster: "posters", screen: "screens", idea: "ideas", pricing: "prices", packaging: "packages", listing: "listings", local: "businesses" };
type OneProps = { s: Subject; form: Form; /** Named in the labels of an added version, such as “ of version B”. */ of?: string; change: (part: Partial<DraftSubject>) => void };
const keyIn = ({ s, change }: Pick<OneProps, "s" | "change">) => { if (s.work) return s.work; const work = newPictures(); change({ work }); return work; };
const setter = ({ s, change }: Pick<OneProps, "s" | "change">) => (k: string) => (v: string) => change({ fields: { ...s.fields, [k]: v } });

/** A picture kept in the browser, as an address the page can show. */
function useUrl(blob: Blob | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => { if (!blob) return setUrl(null); const made = URL.createObjectURL(blob); setUrl(made); return () => URL.revokeObjectURL(made); }, [blob]);
  return url;
}
function Shown({ blob, name, of, dark, onRemove }: { blob: Blob; name: string; of: string; dark?: true; onRemove: () => void }) {
  const url = useUrl(blob);
  return (
    <li className="flex items-center gap-3 py-2 pl-3 pr-1.5">
      <span className="grid h-14 w-16 shrink-0 place-items-center">{url && <img src={url} alt={`${name}${of}`} className="max-h-14 max-w-16 rounded-chip border border-line-2" />}</span>
      <span className="min-w-0 flex-1"><span className="block truncate">{name}</span>{dark && <span className="block text-meta text-fg-2">Shown on a dark ground, since it is nearly white</span>}</span>
      <IconButton name="xmark" kind="ghost" title={`Remove ${name}`} className="!h-8 !w-8" onClick={onRemove} />
    </li>
  );
}
/** The pictures of one place, and room for more until it is full. */
function PicturesOf({ s, change, of = "", place, label, side, most, pdf, limits }: Omit<OneProps, "form"> & { place: string; label: string; side: number; most: number; pdf?: boolean; limits: string }) {
  usePictures();
  const h = picturesOf(s.work), all = h.at[place] ?? [], opening = h.opening?.place === place ? h.opening : undefined, refused = h.refused?.[place], one = most === 1;
  return (
    <div className="flex flex-col gap-2">
      {all.length > 0 && <ul aria-label={`${label}${of}`} className="divide-y divide-line rounded-card border border-line-2 bg-surface">{all.map((p, n) => <Shown key={p.key} blob={p.blob} name={p.name} of={of} dark={p.dark} onRemove={() => removePicture(s.work!, place, n)} />)}</ul>}
      {all.length < most && !opening && <FileDrop one={one} label={`${label}${of}`} files={[]} accept={[...PICTURES, ...(pdf ? ["application/pdf"] : [])]} limits={`${limits} ${NO_HEIC}`} onRemove={() => {}} onAdd={(files) => void addPictures(keyIn({ s, change }), place, one ? files.slice(0, 1) : files, { side, most, pdf })} />}
      {opening && (opening.share === undefined ? <Waiting text="Opening the picture" /> : <Share value={Math.round(opening.share * 100)} text="Drawing the pages" />)}
      {refused && <Notice text={refused} tone={all.length ? "amber" : "red"} />}
    </div>
  );
}

// ---- A quick look

const LOOKED: Record<string, { title: string; limits?: string; example?: string }> = {
  logo: { title: "The logo", limits: "One picture, such as a PNG or a JPEG." }, name: { title: "The name", example: "Such as Norrland" }, slogan: { title: "The slogan", example: "Such as Bread before you wake" },
  poster: { title: "The poster", limits: "One picture of all of it." }, screen: { title: "The first screen", limits: "One screenshot of what people see first." },
};
function LookOf(p: OneProps) {
  const { s, form, of = "", change } = p, l = LOOKED[form]!;
  return isTyped(form) ? <Field label={`${l.title}${of}`} placeholder={l.example} height="h-11" className="text-[15px]" maxLength={form === "name" ? MOST_NAME : MOST_SLOGAN} value={s.text} onChange={(text) => change({ text })} />
    : <PicturesOf {...p} place="own" label={`${l.title}`} side={LOOK_SIDE} most={1} limits={l.limits!} />;
}
function LookForm({ d, p }: { d: Draft; p: OneProps }) {
  const { s, form } = p, set = setter(p), typed = isTyped(form);
  return <>
    <Section title={LOOKED[form]!.title}>
      <LookOf {...p} />
      <Note>{typed ? WORDS : SHORT}</Note>
      {unseenIn(d) && <Note>There is only a picture, so nobody who is blind takes part. The next ones in the group take their place.</Note>}
      <MayTest what={MINE[form]} />
    </Section>
    <Section title="What it really is" note="Nobody is told. Their guesses are compared with it.">
      <Labelled title="What it is for"><Field label="What it is for" placeholder="Such as a bakery that delivers in the morning" maxLength={120} height="h-10" value={s.fields?.what ?? ""} onChange={set("what")} /></Labelled>
      {!typed && <div className="flex flex-col gap-1"><Labelled title="The name on it (optional)"><Field label="The name on it" placeholder="Such as Norrland" maxLength={MOST_NAME} height="h-10" value={s.fields?.name ?? ""} onChange={set("name")} /></Labelled><Note>With it, climbOS counts who still has the name at the end.</Note></div>}
    </Section>
  </>;
}

// ---- An idea or a price list

const PER: Record<PricePer | "", string> = { "": "Each says for themselves", once: "One payment", month: "A month", year: "A year", use: "One use" };
/** The idea or the plans of one version: written down, or in pictures. */
function IdeaOf(p: OneProps & { pictures: boolean }) {
  const { s, form, of = "", change, pictures } = p, plans = form === "pricing", n = countWords(s.text), set = setter(p);
  return pictures ? <>
    <PicturesOf {...p} place="own" label={plans ? "The prices" : "The idea"} side={IDEA_SIDE} most={MOST_IDEA_PICTURES} pdf limits={`Up to ${MOST_IDEA_PICTURES} pictures or pages of a PDF.`} />
    <div className="flex flex-col gap-1"><Labelled title={plans ? "What is sold, in one line" : "What it is, in one line"}><Field label={`${plans ? "What is sold" : "What it is"}, in one line${of}`} placeholder={plans ? "Such as an appointment book for small shops" : "Such as warm lunches brought to schools"} maxLength={120} height="h-10" value={s.fields?.what ?? ""} onChange={set("what")} /></Labelled><Note>Nobody is told. Their own words are compared with it.</Note></div>
  </> : <div className="flex flex-col gap-1">
    <TextArea label={`${plans ? "The plans" : "The idea"}${of}`} rows={plans ? 8 : 6} maxLength={MOST_PLANS} placeholder={plans ? "Starter: free, one calendar\nPro: $12 a month, all calendars" : "What it is, who it is for, and how it works. One sentence is enough."} value={s.text} onChange={(text) => change({ text })} />
    <div className="flex justify-end"><Count n={n} of={MOST_WORDS} over={n > MOST_WORDS} /></div>
  </div>;
}
function IdeaForm({ d, p }: { d: Draft; p: OneProps }) {
  const { s, form } = p, plans = form === "pricing", set = setter(p), pictures = byPictures(s), gives = plans ? null : aboutTold({ title: s.title, text: s.text, fields: s.fields ?? {} }), money = s.fields?.currency ?? CURRENCIES[0]!, per = perOf(d);
  return <>
    {!plans && <Section title="What part of life is it about?" note="People talk about this first, before they hear your idea.">
      <Field label="What part of life is it about?" placeholder="Such as what children eat at school" maxLength={MOST_ABOUT} height="h-11" className="text-[15px]" value={s.fields?.about ?? ""} onChange={set("about")} />
      {gives ? <Note tone="amber">{gives.replace("they saw the idea", "they see the idea").replace("People were asked", "People are asked").replace("it may have given", "it may give")}</Note> : <Note>A few words that don’t give your idea away.</Note>}
    </Section>}
    <Section title={plans ? "The prices" : "The idea"}>
      <Segmented<"text" | "pictures"> label={plans ? "How to add the prices" : "How to add the idea"} value={pictures ? "pictures" : "text"} options={[{ id: "text", title: plans ? "Type the plans" : "Write it down" }, { id: "pictures", title: "Pictures or PDF" }]} onChange={(by) => p.change({ fields: { ...s.fields, by } })} />
      <IdeaOf {...p} pictures={pictures} />
      <Note>{pictures ? SHORT : WORDS}</Note>
      {unseenIn(d) && <Note>There are only pictures, so nobody who is blind takes part. The next ones in the group take their place.</Note>}
      <MayTest what={MINE[form]} />
    </Section>
    <Section title={plans ? "What they know before" : "Its name"}>
      {plans && <Labelled title="What they are looking for (optional)"><Field label="What they are looking for" placeholder="Such as letting customers book appointments" maxLength={MOST_ABOUT} height="h-10" value={s.fields?.about ?? ""} onChange={set("about")} /></Labelled>}
      <div className="flex flex-col gap-1"><Labelled title={plans ? "What it is called (optional)" : "Name of the idea (optional)"}><Field label={plans ? "What it is called" : "Name of the idea"} placeholder={plans ? "Such as Hourly" : "Such as Warm lunch box"} maxLength={MOST_NAME} height="h-10" value={s.title} onChange={(title) => p.change({ title })} /></Labelled>{!plans && <Note>Nobody is told. It names the test in your lists.</Note>}</div>
    </Section>
    <Card title="What they would pay" note={money === OWN_MONEY ? "A range takes five answers in one money, which mixed groups seldom give." : "At the end everybody names four prices, from too cheap to too expensive."}>
      <Row title="Currency"><FindSelect label="Currency" value={money} options={[...CURRENCIES, OWN_MONEY]} title={(c) => currencyTitle(c === OWN_MONEY ? "" : c)} find={(typed) => [...findCurrency(typed), ...(OWN_WORDS.some((w) => w.startsWith(typed.trim().toLowerCase())) ? [OWN_MONEY] : [])]} placeholder="Find a currency or country" onChange={set("currency")} /></Row>
      <Row title="The price is for" note={per === "" ? "They may price it in different ways, so a range takes more people." : plans && pictures && s.fields?.per === undefined ? "climbOS can’t take this from a picture, so check that it fits your prices." : undefined}><Select<PricePer | ""> label="The price is for" value={per} options={["once", "month", "year", "use", ""]} title={(x) => PER[x]} onChange={set("per")} /></Row>
    </Card>
  </>;
}
/** What somebody might type to find “Each in their own money”. */
const OWN_WORDS = ["each", "own", "their own", "local", "mixed"];

// ---- A shelf

type RivalRow = { key: string; name: string; price?: string; rating?: string; line?: string; place?: string; text?: string };
const rowsOf = (json: string | undefined): RivalRow[] => { try { const all: unknown = JSON.parse(json || "[]"); return Array.isArray(all) ? all : []; } catch { return []; } };
const SHELVED: Record<string, { looking: string; such: string; yours: string; name: string; line: string; read: string; readNote: string; picture: string; close: string; around: string }> = {
  packaging: { looking: "What do people come for?", such: "Such as oat drink", yours: "Your package", name: "Such as Norrland", line: "Such as From one valley", read: "What stands on it", readNote: "Read by whoever picks it up.", picture: "One picture of its front.", close: "Its back or sides", around: "What stands beside it" },
  listing: { looking: "What did people search for?", such: "Such as a laptop stand", yours: "Your listing", name: "Such as Fold-flat laptop stand", line: "Such as Folds flat in two seconds", read: "What the listing says", readNote: "Read by whoever opens it, so add delivery, returns and a few reviews.", picture: "Its main picture.", close: "More of its pictures", around: "What else comes up" },
  local: { looking: "What are people looking for?", such: "Such as a plumber", yours: "Your business", name: "Such as Brook Plumbing", line: "Such as A fixed price before we start", read: "What its entry says", readNote: "Read by whoever taps it, so add opening hours and a few reviews.", picture: "One picture, such as your van or your shop.", close: "More of its pictures", around: "Who else comes up" },
};
/** Its name, price, stars, line and place, for yours and for a rival alike. */
function Details({ form, of = "", get, set }: { form: Form; of?: string; get: (k: string) => string; set: (k: string) => (v: string) => void }) {
  const x = SHELVED[form]!;
  return (
    <div className="grid gap-3 @min-[560px]/page:grid-cols-2">
      <Labelled title={form === "packaging" ? "Price (optional)" : "Price (optional)"}><Field label={`Price${of}`} placeholder="Such as $4.99" maxLength={MOST_PRICE} height="h-10" value={get("price")} onChange={set("price")} /></Labelled>
      {form !== "packaging" && <Labelled title="Stars, from 1 to 5 (optional)"><Field label={`Stars${of}`} inputMode="decimal" placeholder="Such as 4.5" maxLength={4} height="h-10" value={get("rating")} onChange={set("rating")} /></Labelled>}
      {form === "local" && <Labelled title="How far away (optional)"><Field label={`How far away${of}`} placeholder="Such as 0.6 miles" maxLength={MOST_PRICE} height="h-10" value={get("place")} onChange={set("place")} /></Labelled>}
      <Labelled title="Line under the name (optional)"><Field label={`Line under the name${of}`} placeholder={x.line} maxLength={MOST_SHELF_LINE} height="h-10" value={get("line")} onChange={set("line")} /></Labelled>
    </div>
  );
}
function ThingOf(p: OneProps) {
  const { s, form, of = "", change } = p, x = SHELVED[form]!, set = setter(p);
  return <>
    <Labelled title="Name"><Field label={`Name${of}`} placeholder={x.name} maxLength={MOST_NAME} height="h-10" value={s.title} onChange={(title) => change({ title })} /></Labelled>
    <Details form={form} of={of} get={(k) => s.fields?.[k] ?? ""} set={set} />
    <div className="flex flex-col gap-2"><h3 className="text-ui font-medium">Picture (optional)</h3><PicturesOf {...p} place="own" label="Picture" side={SHELF_SIDE} most={1} limits={`${x.picture} Without one, climbOS draws a simple one.`} /></div>
    <Labelled title={`${x.read} (optional)`}><TextArea label={`${x.read}${of}`} rows={4} maxLength={MOST_CLOSE_TEXT} placeholder={x.readNote} value={s.text} onChange={(text) => change({ text })} /></Labelled>
    <div className="flex flex-col gap-2"><h3 className="text-ui font-medium">{x.close} (optional)</h3><PicturesOf {...p} place="close" label={x.close} side={SHELF_SIDE} most={MOST_CLOSE} limits={`Up to ${MOST_CLOSE} pictures, seen close up.`} /></div>
  </>;
}
function RivalsOf(p: OneProps) {
  const { s, form, change } = p, rows = rowsOf(s.fields?.rivals), put = (next: RivalRow[]) => change({ fields: { ...s.fields, rivals: JSON.stringify(next) } });
  const edit = (n: number, k: string) => (v: string) => put(rows.map((r, i) => (i === n ? { ...r, [k]: v } : r)));
  return <>
    {rows.map((r, n) => (
      <div key={r.key} role="group" aria-label={`Rival ${n + 1}`} className="flex flex-col gap-3 rounded-card border border-line-2 bg-surface p-4">
        <div className="flex items-center justify-between gap-3"><h3 className="font-medium">Rival {n + 1}</h3><IconButton name="xmark" kind="ghost" title={`Remove rival ${n + 1}`} className="!h-8 !w-8" onClick={() => { put(rows.filter((_, i) => i !== n)); if (s.work) for (const _ of picturesOf(s.work).at[r.key] ?? []) removePicture(s.work, r.key, 0); }} /></div>
        <Labelled title="Name"><Field label={`Name of rival ${n + 1}`} maxLength={MOST_NAME} height="h-10" value={r.name} onChange={edit(n, "name")} /></Labelled>
        <Details form={form} of={` of rival ${n + 1}`} get={(k) => (r as Record<string, string | undefined>)[k] ?? ""} set={(k) => edit(n, k)} />
        <PicturesOf {...p} of={` of rival ${n + 1}`} place={r.key} label="Picture" side={SHELF_SIDE} most={1} limits="One picture. Without one, climbOS draws a simple one." />
        <Labelled title={`${SHELVED[form]!.read} (optional)`}><TextArea label={`${SHELVED[form]!.read}, rival ${n + 1}`} rows={2} maxLength={MOST_CLOSE_TEXT} value={r.text ?? ""} onChange={edit(n, "text")} /></Labelled>
      </div>
    ))}
    {rows.length < MOST_ADDED && <Button icon="plus" className="self-start" onClick={() => put([...rows, { key: `r${crypto.randomUUID().slice(0, 8)}`, name: "" }])}>Add a rival</Button>}
  </>;
}
/** The shelf in its first order, drawn once the person asks for it. */
function SeeShelf({ v }: { v: Version | undefined }) {
  usePictures();
  const [open, setOpen] = useState(false), [url, setUrl] = useState<string | null>(null), [wrong, setWrong] = useState<string | null>(null), ready = v && !ideaTrouble({ ...v.given, fields: { ...v.given.fields, ...(v.raw.rivals ? { rivals: v.raw.rivals } : {}) } }), mark = ready ? JSON.stringify([v.given.title, v.given.fields]) : "", at = v?.held.at, latest = useRef(v);
  latest.current = v;
  useEffect(() => {
    if (!open || !mark) return;
    let on = true, made: string | undefined;
    // Not at every letter: a picture takes a moment to draw.
    const t = setTimeout(() => void (async () => {
      const { given, raw, held } = latest.current!, subject = { type: "shelf" as const, title: given.title, text: given.text, files: [], fields: given.fields }, { drawShelf } = await import("@/lib/shelf-picture"), [one] = await drawShelf(readShelf(subject), shelfPictures({ held, raw }, subject), 1);
      if (on && one) { made = URL.createObjectURL(one); setWrong(null); setUrl(made); }
    })().catch((e: unknown) => { if (on) setWrong(e instanceof Error ? e.message : "It couldn’t be drawn. Try again."); }), 300);
    return () => { on = false; clearTimeout(t); if (made) URL.revokeObjectURL(made); };
  }, [open, mark, at]);
  return ready ? (
    <div className="flex flex-col gap-2">
      <Disclosure title="See what they see first" note="In one of six orders" open={open} onToggle={() => setOpen(!open)} />
      {open && (wrong ? <Notice text={wrong} /> : url ? <img src={url} alt={`“${v.given.title}” among its rivals`} width={1200} height={960} className="h-auto w-full rounded-card border border-line-2" /> : <Waiting text="Drawing the picture" />)}
    </div>
  ) : null;
}
/** What was typed and is still shown for nobody, because a made-up rival can’t be given one like it. */
function dropped(shelf: Shelf | null, fields: Record<string, string>): string | null {
  const own = shelf?.things.find((t) => t.own), none = [fields.price?.trim() && !own?.price && "price", shelf?.form === "local" && fields.place?.trim() && !own?.place && "distance"].filter(Boolean);
  return own && none.length ? `There is no number in your ${none.join(" or ")}, so nobody’s is shown.` : null;
}
function ShelfForm({ d, p }: { d: Draft; p: OneProps }) {
  usePictures();
  const { s, form } = p, x = SHELVED[form]!, set = setter(p), own = s.fields?.others === "own", v = versionsIn(d)[0], shelf = ((): Shelf | null => { try { return v ? readShelf({ type: "shelf", title: v.given.title, files: [], fields: v.given.fields }) : null; } catch { return null; } })(), lost = own ? null : dropped(shelf, s.fields ?? {});
  return <>
    <Section title={x.looking}><Field label={x.looking} placeholder={x.such} maxLength={MOST_WHAT} height="h-11" className="text-[15px]" value={s.fields?.what ?? ""} onChange={set("what")} /></Section>
    <Section title={x.yours} note="Nobody is told that it is the one you test.">
      <ThingOf {...p} />
      {lost && <Note tone="amber">{lost}</Note>}
      <Note>{SHORT}</Note>
      <MayTest what={MINE[form]} />
    </Section>
    <Section title={x.around}>
      <Segmented<"made" | "own"> label={x.around} value={own ? "own" : "made"} options={[{ id: "made", title: "Made-up rivals" }, { id: "own", title: "Rivals you add" }]} onChange={(others) => p.change({ fields: { ...s.fields, others, ...(others === "own" && !rowsOf(s.fields?.rivals).length ? { rivals: JSON.stringify([{ key: `r${crypto.randomUUID().slice(0, 8)}`, name: "" }]) } : {}) } })} />
      <Note>{own ? `Up to ${MOST_ADDED}. Their names stay in your team: a shared report says Rival A.` : `Five of them${s.fields?.price?.trim() && !lost ? ", some cheaper and some dearer than yours" : ""}. None is a real ${form === "local" ? "business" : "brand"}.`}</Note>
      {own && <RivalsOf {...p} />}
      <SeeShelf v={v} />
    </Section>
  </>;
}

// ---- What is kept, and the page

/** What was typed of the versions shown, with their small pictures. */
const kept = (d: Draft): KeptWork[] => { const s = pageOf(d); return s ? [s, ...versionsOf(d)].map((v) => { const pictures = keptOf(v.work), any = v.text.trim() || v.title.trim() || pictures || Object.entries(v.fields ?? {}).some(([k, x]) => !["form", "by", "others", "currency", "per"].includes(k) && x.trim()); return { title: v.title, fields: v.fields ?? {}, name: "", ...(any ? { text: v.text } : {}), ...(pictures ? { pictures } : {}) }; }) : []; };
const back = (type: IdeaKind, k: KeptWork): DraftSubject => ({ type, title: k.title, text: k.text ?? "", files: [], fields: k.fields, ...(k.pictures ? { work: newPictures(backFrom(k.pictures)) } : {}) });
/** Keeps what was typed in this browser's own database, and brings it back when the page was closed or loaded again. Gives whether it is kept: null until that is known. */
function useKept(d: Draft, set: FormProps["set"], place: string): boolean | null {
  const s = pageOf(d)!, type = s.type as IdeaKind, changes = usePictures(), [looked, setLooked] = useState(false), [on, setOn] = useState<boolean | null>(null), said = JSON.stringify([s.title, s.text, s.fields, versionsOf(d).map((v) => [v.title, v.text, v.fields])]);
  const first = useRef({ set, skip: Boolean(s.work || s.text || s.title || (d.again && !d.reloaded)) });
  first.current.set = set;
  useEffect(() => {
    if (first.current.skip) return setLooked(true);
    let here = true;
    void keptWorks(place).then((found) => {
      const now = pageOf(draft.now);
      if (!here) return;
      // Whatever was typed or added meanwhile is newer than what was kept.
      if (found?.length && now?.type === type && !now.work && !now.title.trim() && !now.text.trim()) {
        const [one, ...rest] = found.map((k) => back(type, k));
        first.current.set({ subject: { ...one!, fields: { ...one!.fields, ...now.fields } }, versions: [...(draft.now.versions ?? []).filter((v) => v.type !== type), ...rest], ...(rest.length ? { place: "cloud" as const } : {}) });
      }
      setLooked(true);
    });
    return () => { here = false; };
  }, [place, type]);
  useEffect(() => {
    if (!looked) return;
    const t = setTimeout(() => { if (pageOf(draft.now)?.type === type) void keepWorks(place, kept(draft.now)).then(setOn); }, 600);
    return () => clearTimeout(t);
  }, [looked, place, type, said, changes]);
  return on;
}
/** A quick look, an idea or prices, or a shelf. */
function IdeasForm({ d, set, team }: FormProps & { team: TeamId }) {
  usePictures();
  const { me } = useApp(), s = pageOf(d)! as Subject, form = ideasForm(s), { change, field } = edits({ d, set }), stays = useKept(d, set, placeOf(me.id, team, s.type)), [clearing, setClearing] = useState(false), p: OneProps = { s, form, change }, any = kept(d).some((k) => k.text !== undefined);
  const clear = () => {
    for (const v of [s, ...versionsOf(d)]) dropPictures(v.work);
    set({ subject: { type: s.type, title: "", text: "", files: [], fields: { form } }, versions: (d.versions ?? []).filter((v) => v.type !== s.type) });
    setClearing(false);
  };
  return (
    <>
      <section className="flex flex-col gap-2">
        <h2 className="text-section-title">What is it?</h2>
        <Segmented<Form> label="What it is" value={form} options={formsOf(s.type).map((id) => ({ id, title: TITLES[id] }))} onChange={(id) => field("form", id, { template: undefined })} />
      </section>
      {s.type === "look" ? <LookForm d={d} p={p} /> : s.type === "idea" ? <IdeaForm d={d} p={p} /> : <ShelfForm d={d} p={p} />}
      {any && <div className="flex min-h-7 flex-wrap items-center justify-between gap-x-3 gap-y-1"><Note>{stays === false ? "Kept until you close this page." : "Kept in this browser until you start."}</Note><Button size="small" kind="ghost" onClick={() => setClearing(true)}>Clear the form</Button></div>}
      <Confirm open={clearing} title="Clear the form?" text="What you typed and added here is taken out of this browser. The files on your computer stay as they are." actions={[{ title: "Clear", danger: true, onClick: clear }]} onClose={() => setClearing(false)} />
      {hasVersions(s.type, form) && <Versions d={d} set={set} note="The same people get every version.">
        {(v, n, edit) => { const one: OneProps = { s: v as Subject, form, of: ` of version ${"BC"[n]}`, change: edit }; return s.type === "look" ? <LookOf {...one} /> : s.type === "idea" ? <IdeaOf {...one} pictures={byPictures(s)} /> : <ThingOf {...one} />; }}
      </Versions>}
    </>
  );
}

/** What each of these is on the New test page: who takes part, what they do under the page's title, and its form. */
export const IDEA_PAGES: Partial<Record<string, { who: string; does: string; Form: (p: FormProps & { team: TeamId }) => React.ReactNode }>> = {
  look: { who: "Who sees it", does: "see it for a moment", Form: IdeasForm },
  idea: { who: "Who is asked", does: "hear your idea or see your prices", Form: IdeasForm },
  shelf: { who: "Who shops", does: "choose between yours and others", Form: IdeasForm },
};
/** What was added in a few words, for the list of what was chosen. */
export function ideasSaid(s: DraftSubject): string {
  if (!isIdeas(s.type)) return "";
  const form = ideasForm(s), pictures = picturesOf(s.work).at.own ?? [];
  if (s.type === "look") return isTyped(form) ? s.text.trim() : pictures.length ? [TITLES[form], s.fields?.name?.trim()].filter(Boolean).join(", ") : "";
  if (s.type === "idea") { const n = countWords(s.text), added = byPictures(s) ? (pictures.length ? plural(pictures.length, "picture") : "") : n ? plural(n, "word") : ""; return added && [s.title.trim() || TITLES[form], added].join(", "); }
  const rivals = s.fields?.others === "own" ? rowsOf(s.fields.rivals).filter((r) => r.name.trim()).length : 0;
  return s.title.trim() && `${s.title.trim()}, among ${rivals ? plural(rivals, "rival") : "made-up rivals"}`;
}
/** Takes what was started out of this browser. */
export function forgetIdeas(d: Draft, user: string, team: string) {
  const s = pageOf(d);
  if (!s || !isIdeas(s.type)) return;
  for (const v of [s, ...versionsOf(d)]) dropPictures(v.work);
  void keepWorks(placeOf(user, team, s.type), []);
}
/** What is tested, in a word. */
export const ideaThing = (s: DraftSubject): string => kindOfIdeas(s.type as IdeaKind, ideasForm(s)).noun;
