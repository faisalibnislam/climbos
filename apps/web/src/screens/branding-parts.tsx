"use client";
// The controls of the Branding page: words that keep what is being typed, colors, pictures, fonts, social links and the order of a report's parts.
import { Popover } from "@base-ui/react/popover";
import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { type Blank, BLANKS_OF, type EmailKind, FONTS, type FontId, LIMITS, type Look, type Picture, SOCIAL, stack, type Wording } from "@climbos/engine/brand";
import { partTitles, REPORT_PARTS, type ReportPart } from "@climbos/engine";
import { type Change, FONT_CSS, HUE_COUNT, inOrder, insertAt, moveIn, PALETTE, readColor, type Saved, tidyWords, withHttps } from "@/lib/branding";
import { call, Problem, refresh, useAct } from "@/lib/call";
import { emptyFile } from "@/lib/empty-file";
import { Button, Check, cx, Field, Icon, IconButton, Notice, Pad, Row, Select, Sheet, Tag, TextArea, Waiting } from "@/ui/kit";
import { FileDrop } from "@/ui/file-drop";
import { FindSelect } from "@/ui/find-select";
import type { TeamId } from "./app";
import type { See } from "./branding-preview";

/** Where a change shows, so that the preview goes there. */
export type Where = { in?: "email" | "report"; end?: boolean };
export type Edit = { team: TeamId; can: boolean; /** As it is with everything typed so far. */ now: Saved; see: See; edit: (c: Change, where?: Where) => void; show: (s: Partial<See>) => void };
export const EditContext = createContext<Edit | null>(null);
export const useEdit = () => useContext(EditContext)!;

/** Shows what is being typed until the field is left. What comes back from the server has no space at its end, which would swallow the one just typed. */
function useTyped(value: string, onChange: (v: string) => void) {
  const [typed, setTyped] = useState<string | null>(null);
  return { value: typed ?? value, onChange: (t: string) => { setTyped(t); onChange(t); }, onBlur: () => setTyped(null) };
}
export function Words({ label, value, onChange, most, rows, placeholder, className, wrong }: { label: string; value: string; onChange: (v: string) => void; most: number; /** More than one line. */ rows?: number; placeholder?: string; className?: string; wrong?: boolean }) {
  const p = { label, maxLength: most, disabled: !useEdit().can, placeholder, className, "aria-invalid": wrong || undefined, ...useTyped(value, onChange) };
  return rows ? <TextArea rows={rows} {...p} /> : <Field {...p} />;
}
/** An address people type. It is kept once it is whole, with the https:// that most leave out. */
export function AddressField({ label, value, onChange, placeholder, className }: { label: string; value: string; onChange: (v: string) => void; placeholder: string; className?: string }) {
  const { can } = useEdit(), [typed, setTyped] = useState<string | null>(null), t = typed ?? value, bad = wrongAddress(t), [left, setLeft] = useState(false);
  return (
    <span className={cx("flex flex-col gap-1", className)}>
      <Field label={label} disabled={!can} inputMode="url" spellCheck={false} aria-invalid={(left && bad) || undefined} placeholder={placeholder} value={t} onChange={(x) => { setTyped(x); setLeft(false); if (!wrongAddress(x)) onChange(withHttps(x)); }} onBlur={() => { setLeft(true); if (!bad) setTyped(null); }} />
      {left && bad && <span role="alert" className="text-meta text-red">Type a whole address, such as example.com.</span>}
    </span>
  );
}
export const wrongAddress = (typed: string) => { const t = withHttps(typed); if (!t) return false; try { return /[\s"'<>\\]/.test(t) || t.length > 300 || !/\.[a-z0-9-]{2,}$/i.test(new URL(t).hostname); } catch { return true; } };

/** Rare choices, one press further in. It says when something in there was changed. */
export function More({ title = "More", changed, children }: { title?: string; changed: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false), id = useId();
  return (
    <>
      <div className="px-2 py-1.5"><button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} className="flex min-h-9 w-full items-center gap-2 rounded-control px-2 text-left text-fg-2 hover:bg-hover hover:text-fg"><Icon name={open ? "chevron-down" : "chevron-right"} size={10} /><span className="flex-1">{title}</span>{changed && <Tag text="Changed" />}</button></div>
      {open && <div id={id} className="divide-y divide-line">{children}</div>}
    </>
  );
}

// Colors

type Shade = { hex: string; name: string };
/** Colors side by side. The arrow keys go along them, and up and down a row. */
function Swatches({ label, all, value, onPick, start }: { label: string; all: Shade[]; value: string; onPick: (hex: string) => void; /** The keyboard starts here. */ start?: React.RefObject<HTMLButtonElement | null> }) {
  const at = Math.max(0, all.findIndex((c) => c.hex === value));
  return (
    <div role="radiogroup" aria-label={label} className="grid gap-1" style={{ gridTemplateColumns: `repeat(${HUE_COUNT}, minmax(0, 1fr))` }}>
      {all.map(({ hex, name }, n) => (
        <button key={name} ref={n === at ? start : undefined} type="button" role="radio" aria-label={name} title={name} aria-checked={hex === value} tabIndex={n === at ? 0 : -1} onClick={() => onPick(hex)}
          onKeyDown={(e) => { const by = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: HUE_COUNT, ArrowUp: -HUE_COUNT }[e.key]; if (!by) return; e.preventDefault(); (e.currentTarget.parentElement!.children[n + by] as HTMLElement | undefined)?.focus(); }}
          style={{ background: hex }} className="grid aspect-square w-full place-items-center rounded-tiny border border-line-3">{hex === value && <span className="grid size-3.5 place-items-center rounded-full bg-surface text-fg"><Icon name="check" size={8} /></span>}</button>
      ))}
    </div>
  );
}
/** A color to type or to pick. While it isn't whole yet, the last whole one stays in use. */
export function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (hex: string) => void }) {
  const { can, now } = useEdit(), [typed, setTyped] = useState<string | null>(null), bad = typed !== null && !readColor(typed), start = useRef<HTMLButtonElement>(null);
  const used = [...new Set([now.color, ...Object.values(now.look.color)])].map((hex) => ({ hex, name: `Yours, ${hex}` })), pick = (hex: string) => { setTyped(null); onChange(hex); };
  return (
    <span className="flex flex-col items-end gap-1">
      <span className="flex items-center gap-2">
        <Popover.Root>
          <Popover.Trigger disabled={!can} aria-label={`${label}: open the palette`} className="size-9 shrink-0 rounded-control border border-line-3 shadow-xs disabled:opacity-45" style={{ background: value }} />
          <Popover.Portal><Popover.Positioner side="bottom" align="end" sideOffset={6} className="z-50"><Popover.Popup initialFocus={start} className="pop flex w-80 max-w-(--available-width) flex-col gap-2.5 rounded-card bg-surface p-3 text-ui text-fg shadow-md outline-none">
            <Popover.Title className="font-medium">{label}</Popover.Title>
            <Swatches label="Your colors" all={used} value={value} onPick={pick} /><Swatches label="Palette" all={PALETTE} value={value} onPick={pick} start={start} />
          </Popover.Popup></Popover.Positioner></Popover.Portal>
        </Popover.Root>
        <Field label={label} disabled={!can} value={typed ?? value} maxLength={24} spellCheck={false} aria-invalid={bad || undefined} onChange={(x) => { setTyped(x); const c = readColor(x); if (c) onChange(c); }} onBlur={() => { if (!bad) setTyped(null); }} className="!w-28 font-mono" />
      </span>
      {bad && <span className="max-w-56 text-right text-meta text-red">Use # and six digits or letters, such as #1f6feb.</span>}
    </span>
  );
}

// Pictures

const read = (f: File) => new Promise<string>((done, fail) => { const r = new FileReader(); r.onload = () => done(String(r.result).split(",")[1] ?? ""); r.onerror = fail; r.readAsDataURL(f); });
/** Every kind of picture a look takes. */
const PICTURE_TYPES = "image/png,image/jpeg,image/webp,image/svg+xml";
/** One picture on the ground it is for, with what changes it under it. `spare` is what is used there while it has none of its own. */
export function PictureTile({ picture, title, short, spare, dark, shape = "h-20", added }: { picture: Picture; title: string; /** What stands under it, where the title would only repeat what is over it. */ short?: string; spare?: string; dark?: boolean; shape?: string; /** Told once a new one is kept. */ added?: () => void }) {
  const { team, can, now } = useEdit(), file = useRef<HTMLInputElement>(null), { busy, error, act } = useAct(), own = now.pictures[picture], src = own ?? spare;
  const save = (f: File | null) => void act(async () => {
    const none = f && emptyFile(f);
    if (none) throw new Problem("empty", none);
    if (f && f.size > 3_000_000) throw new Problem("big", "Use a picture under 3 MB.");
    await call("look.picture", { team, picture, file: f && (await read(f)) }); if (f) added?.(); refresh("looks.get", "teams.get");
  });
  return (
    <div role="group" aria-label={title} className="flex min-w-0 flex-1 basis-36 flex-col gap-1.5">
      <div className={cx("flex items-center justify-center overflow-hidden rounded-control border border-line-2 p-3", dark ? "bg-[#161815]" : "bg-white", shape)}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {src ? <img src={src} alt={own ? title : `${title}: the same one`} className={cx("max-h-full max-w-full object-contain", !own && "opacity-70")} /> : <span className={cx("text-meta", dark ? "text-white/60" : "text-black/55")}>None yet</span>}
      </div>
      {short && <p className="text-meta text-fg-2">{short}{!own && src ? ", the same one" : ""}</p>}
      {busy ? <Waiting text="Saving the picture" /> : can && <div className="flex gap-1.5">
        <input ref={file} type="file" data-picture={picture} accept={PICTURE_TYPES} hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) save(f); e.target.value = ""; }} />
        <Button size="small" aria-label={`${own ? "Replace" : "Choose"}: ${title}`} onClick={() => file.current?.click()}>{own ? "Replace…" : "Choose…"}</Button>
        {own && <IconButton name="trash" kind="ghost" title={`Remove: ${title}`} className="!h-7 !w-7" onClick={() => save(null)} />}
      </div>}
      {error && <Notice text={error} />}
    </div>
  );
}

// Fonts

/** Its words in this font once they are in sight, so that opening the list doesn't load every font at once. */
function InFont({ family, children }: { family: string; children: ReactNode }) {
  const me = useRef<HTMLSpanElement>(null), [seen, setSeen] = useState(false);
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return setSeen(true);
    const eye = new IntersectionObserver((all) => { if (all.some((e) => e.isIntersecting)) { setSeen(true); eye.disconnect(); } });
    eye.observe(me.current!);
    return () => eye.disconnect();
  }, []);
  return <span ref={me} style={seen ? { fontFamily: family } : undefined}>{children}</span>;
}
export type FontPart = "heading" | "text";
const KINDS = { serif: "serif", sans: "sans serif", mono: "monospace typewriter" } as const;
export function FontPick({ part, label }: { part: FontPart; label: string }) {
  const { can, now, edit } = useEdit(), own = now.fonts[part], list: FontId[] = ["usual", ...(own ? ["own"] : []), ...Object.keys(FONTS)];
  const title = (f: FontId) => (f === "usual" ? "climbOS’s usual font" : f === "own" ? (own?.name ?? "Your font") : FONTS[f]!.name), family = (f: FontId) => stack(f, "inherit", f === "own" ? `own ${part}` : undefined);
  return <FindSelect label={label} value={now.look[part]} options={list} title={title} face={(f) => (f === "usual" ? title(f) : <InFont family={family(f)}>{title(f)}</InFont>)} placeholder="Find a font" className="w-52" disabled={!can}
    find={(typed) => list.filter((f) => `${title(f)} ${FONTS[f] ? KINDS[FONTS[f].fallback] : ""}`.toLowerCase().includes(typed.trim().toLowerCase()))} onChange={(f) => edit({ look: { [part]: f } })} />;
}
/** What the list of fonts is written in. */
export function FontFiles() {
  const { fonts } = useEdit().now;
  return <style>{FONT_CSS + (["heading", "text"] as const).map((p) => (fonts[p] && !/['()\\<]/.test(fonts[p].url) ? `@font-face{font-family:'own ${p}';font-display:swap;src:url('${fonts[p].url}')}` : "")).join("")}</style>;
}
/** The standard fonts that Gmail and Outlook show instead. */
export function standIns(look: Look): string {
  const of = (f: FontId, usual: string) => (f === "usual" ? usual : f === "own" ? "Arial" : { serif: "Georgia", sans: "Arial", mono: "Courier New" }[FONTS[f]!.fallback]), [h, t] = [of(look.heading, "Georgia"), of(look.text, "Arial")];
  return h === t ? h : `${h} and ${t}`;
}
/** A font file of the team's own. */
export function FontFile({ part, title }: { part: FontPart; title: string }) {
  const { team, can, now } = useEdit(), own = now.fonts[part], [open, setOpen] = useState(false), [file, setFile] = useState<File | null>(null), [may, setMay] = useState(false), { busy, error, setError, act } = useAct();
  const close = () => { setOpen(false); setFile(null); setMay(false); setError(null); }, none = file && emptyFile(file), wrong = none ?? (file && file.size > 1_000_000 ? "Use a font under 1 MB." : null);
  const save = (f: File | null) => act(async () => { await call("look.font", { team, part, file: f && (await read(f)), ...(f ? { name: f.name, may } : {}) }); refresh("looks.get"); });
  return (
    <Row title={title} note={own ? own.name : "WOFF2, WOFF, TTF or OTF, up to 1 MB"}>
      {can && <Button disabled={busy} aria-label={`${own ? "Replace" : "Choose"} the font file ${title.toLowerCase()}`} onClick={() => setOpen(true)}>{own ? "Replace…" : "Choose…"}</Button>}
      {can && own && <Button kind="ghost" disabled={busy} aria-label={`Remove the font file ${title.toLowerCase()}`} onClick={() => void save(null)}>Remove</Button>}
      {!open && error && <Notice text={error} />}
      <Sheet title={`Your own font ${title.toLowerCase()}`} open={open} onClose={close} onSubmit={() => { if (file && !wrong && may && !busy) void save(file).then((ok) => { if (ok) close(); }); }}
        footer={<><Button onClick={close}>Cancel</Button><Button type="submit" kind="primary" disabled={!file || Boolean(wrong) || !may || busy}>{busy ? "Adding…" : "Add font"}</Button></>}>
        <div className="flex flex-col gap-3">
          <FileDrop one label="Font file" accept={[".woff2", ".woff", ".ttf", ".otf"]} limits="WOFF2, WOFF, TTF or OTF, up to 1 MB" files={file ? [{ key: "f", name: file.name, mime: "font", size: file.size, progress: 1, done: true, note: "Ready to add", ...(wrong ? { error: wrong } : {}) }] : []} onAdd={(f) => { setFile(f[0] ?? null); setError(null); }} onRemove={() => setFile(null)} />
          <Check label="Our team may use this font in emails and on web pages" note="Many bought fonts need a license for the web." on={may} onChange={setMay} />
          {error && <Notice text={error} />}{busy && <Waiting text="Adding the font" />}
        </div>
      </Sheet>
    </Row>
  );
}

// Words of the emails

const BLANK_NAMES: Record<Blank, string> = { name: "Their name", site: "Website", grade: "Grade", score: "Score", summary: "Summary", company: "Your company" };
const FIELDS: [keyof Wording, string][] = [["subject", "Subject"], ["heading", "Heading"], ["message", "Message"], ["button", "Button"]];
/** The words of one email. They start as climbOS's own, and a field that is emptied goes back to them. */
export function EmailWords({ kind }: { kind: EmailKind }) {
  const { can, now, edit } = useEdit(), usual = now.usual[kind], own = now.wordings[kind], [typed, setTyped] = useState<{ key: keyof Wording; text: string } | null>(null), [full, setFull] = useState(false);
  const box = useRef<HTMLDivElement>(null), last = useRef<keyof Wording>("message"), caret = useRef<number | null>(null), input = (k: keyof Wording) => box.current!.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-word=${k}]`)!;
  const change = (key: keyof Wording, text: string) => { setFull(false); setTyped({ key, text }); edit({ words: { [kind]: tidyWords({ [key]: text }, usual) } }, { in: "email" }); };
  useLayoutEffect(() => { if (caret.current !== null) { input(last.current).setSelectionRange(caret.current, caret.current); caret.current = null; } });
  const put = (b: Blank) => {
    const key = last.current, el = input(key), next = insertAt(el.value, el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length, `{${b}}`, LIMITS[key]);
    el.focus();
    if (!next) return setFull(true);
    caret.current = next.at; change(key, next.text);
  };
  return (
    <Pad className="flex flex-col gap-3">
      <div ref={box} className="flex flex-col gap-3">{FIELDS.map(([key, title]) => {
        const p = { label: title, "data-word": key, disabled: !can, maxLength: LIMITS[key], placeholder: usual[key], value: typed?.key === key ? typed.text : own?.[key] || usual[key], onChange: (t: string) => change(key, t), onFocus: () => { last.current = key; }, onBlur: () => setTyped(null) };
        return <div key={key} className="flex flex-col gap-1.5"><span aria-hidden>{title}</span>{key === "message" ? <TextArea rows={4} {...p} /> : <Field {...p} />}</div>;
      })}</div>
      {can && <div role="group" aria-label="Insert at the cursor" className="flex flex-wrap items-center gap-1.5"><span className="mr-1 text-meta text-fg-2">Insert at the cursor:</span>{BLANKS_OF[kind].map((b) =>
        // The field keeps the cursor while a button is pressed with the mouse.
        <Button key={b} size="small" icon="plus" onMouseDown={(e) => e.preventDefault()} onClick={() => put(b)}>{BLANK_NAMES[b]}</Button>)}</div>}
      {full && <Notice tone="amber" text="There is no room for it in this field." />}
      {can && own && Object.values(own).some(Boolean) && <Button icon="rotate-left" className="self-start" onClick={() => { setTyped(null); edit({ words: { [kind]: { subject: "", heading: "", message: "", button: "" } } }, { in: "email" }); }}>Use climbOS’s words</Button>}
    </Pad>
  );
}

// Social links

const SOCIAL_NAMES: Record<(typeof SOCIAL)[number], string> = { linkedin: "LinkedIn", instagram: "Instagram", facebook: "Facebook", x: "X", youtube: "YouTube", tiktok: "TikTok", website: "Website" };
/** Up to six. A row that isn't whole yet stays here and is kept once it is. */
export function SocialLinks() {
  const { can, now, edit } = useEdit(), kept = now.look.email.social, ids = useRef(0), [rows, setRows] = useState(() => kept.map((s) => ({ ...s, id: ids.current++ }))), whole = rows.filter((r) => r.url);
  // Changed by somebody else, or refused: what is kept counts, and unfinished rows stay.
  const same = JSON.stringify(whole.map(({ kind, url }) => ({ kind, url }))) === JSON.stringify(kept);
  useEffect(() => { if (!same) setRows((r) => [...kept.map((s) => ({ ...s, id: ids.current++ })), ...r.filter((x) => !x.url)]); }, [same]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (next: typeof rows) => { setRows(next); edit({ look: { email: { social: next.filter((r) => r.url).map(({ kind, url }) => ({ kind, url })) } } }, { in: "email", end: true }); };
  return (
    <Pad className="flex flex-col gap-2.5"><span>Social links</span>
      {rows.map((r, n) => (
        <div key={r.id} role="group" aria-label={`Social link ${n + 1}`} className="flex items-start gap-2">
          <Select label="Network" value={r.kind} options={SOCIAL} title={(k) => SOCIAL_NAMES[k]} onChange={(kind) => set(rows.map((x) => (x.id === r.id ? { ...x, kind } : x)))} className="w-32" disabled={!can} />
          <AddressField label={`Address of ${SOCIAL_NAMES[r.kind]}`} placeholder="linkedin.com/company/example" value={r.url} onChange={(url) => set(rows.map((x) => (x.id === r.id ? { ...x, url } : x)))} className="min-w-0 flex-1" />
          {can && <IconButton name="xmark" kind="ghost" title="Remove this link" onClick={() => set(rows.filter((x) => x.id !== r.id))} />}
        </div>
      ))}
      {can && rows.length < LIMITS.social && <Button icon="plus" className="self-start" onClick={() => setRows([...rows, { id: ids.current++, kind: SOCIAL.find((k) => !rows.some((r) => r.kind === k)) ?? "website", url: "" }])}>Add a link</Button>}
    </Pad>
  );
}

// The report

/** A button in the report. It needs words and an address, and is kept once it has both. */
export function ReportButton() {
  const { now, edit } = useEdit(), kept = now.look.report.button, [draft, setDraft] = useState(kept ?? { label: "", url: "" }), set = (part: Partial<typeof draft>) => {
    const next = { ...draft, ...part }; setDraft(next);
    if (next.label.trim() && next.url) edit({ look: { report: { button: next } } }, { in: "report", end: true }); else if (kept) edit({ look: { report: { button: null } } }, { in: "report", end: true });
  };
  const half = Boolean(draft.label.trim()) !== Boolean(draft.url);
  return (
    <Pad className="flex flex-col gap-1.5"><span>Button at the end</span>
      <div className="flex flex-wrap items-start gap-2"><Words label="What the button says" placeholder="Book a call" most={LIMITS.label} value={draft.label} onChange={(label) => set({ label })} className="min-w-36 flex-1" /><AddressField label="Where the button leads" placeholder="example.com/call" value={draft.url} onChange={(url) => set({ url })} className="min-w-36 flex-1" /></div>
      {half && <p className="text-meta text-fg-2">{draft.url ? "Type what it says, and it shows." : "Add an address, and it shows."}</p>}
    </Pad>
  );
}
/** The parts of a report, to move up and down. */
export function PartOrder() {
  const { can, now, edit } = useEdit(), { order } = now.look.report, parts = inOrder(REPORT_PARTS, order), [said, setSaid] = useState("");
  const move = (p: ReportPart, by: 1 | -1) => { const next = moveIn(REPORT_PARTS, order, p, by); edit({ look: { report: { order: next } } }, { in: "report" }); setSaid(`${partTitles[p]} is now ${inOrder(REPORT_PARTS, next).indexOf(p) + 1} of ${parts.length}`); };
  return (
    <Pad className="flex flex-col gap-1.5"><div className="flex min-h-7 items-center justify-between gap-2"><span>Order of the parts</span>{can && order.length > 0 && <Button size="small" kind="ghost" onClick={() => edit({ look: { report: { order: [] } } }, { in: "report" })}>Usual order</Button>}</div>
      <ol className="divide-y divide-line rounded-control border border-line-2">{parts.map((p, n) => (
        <li key={p} className="flex min-h-10 items-center gap-1 py-0.5 pl-3 pr-1"><span className="min-w-0 flex-1 truncate">{partTitles[p]}</span>
          {can && <><IconButton name="chevron-down" kind="ghost" title={`Move ${partTitles[p]} up`} aria-disabled={n === 0} className="[&>svg]:rotate-180 aria-disabled:opacity-30" onClick={() => { if (n) move(p, -1); }} /><IconButton name="chevron-down" kind="ghost" title={`Move ${partTitles[p]} down`} aria-disabled={n === parts.length - 1} className="aria-disabled:opacity-30" onClick={() => { if (n < parts.length - 1) move(p, 1); }} /></>}</li>
      ))}</ol>
      <p role="status" className="sr-only">{said}</p>
    </Pad>
  );
}
