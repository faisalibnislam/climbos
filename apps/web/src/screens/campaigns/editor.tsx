"use client";
// The email editor: blocks on the left, the email in the middle, the chosen block's settings on the right. It knows nothing of campaigns, so automations use it too.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { goodLink, problemsOf, type Block, type EmailDoc, type Look, type Side } from "@climbos/cloud/letter";
import { call, Problem } from "@/lib/call";
import { Button, Check, cx, Field, Icon, IconButton, Menu, Notice, Segmented, TextArea, useNarrow, type IconName } from "@/ui/kit";
import { Job } from "@/ui/progress";
import { undoable } from "@/ui/toast";
import { Workspace } from "@/ui/workspace";
import type { TeamId } from "../app";
import { after, change, find, fits, insert, keep, layout, LAYOUTS, MAIN, make, moveBy, moveTo, newId, redo, START, take, undo, type Past, type Spot, type Type } from "./blocks";
import { htmlOf, useAround } from "./data";
import { EmailFrame } from "./frame";
import { FieldWords, LineWords, RichWords } from "./words";

const TYPES: { id: Type; title: string; icon: IconName }[] = [{ id: "text", title: "Text", icon: "text-size" }, { id: "heading", title: "Heading", icon: "heading" }, { id: "picture", title: "Picture", icon: "image" }, { id: "button", title: "Button", icon: "square" }, { id: "line", title: "Line", icon: "minus" }, { id: "space", title: "Space", icon: "angles-up-down" }, { id: "columns", title: "Two columns", icon: "table-columns" }];
const titleOf = (t: Type) => TYPES.find((x) => x.id === t)!.title, FOOT = "foot", MOST = 2_000_000, SANS = "-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif", SERIF = "Georgia,'Times New Roman',serif";
/** Black or white, as the email itself decides it. */
function inkOn(hex: string) { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number]; return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? "#111111" : "#ffffff"; }
const base64 = (file: File) => new Promise<string>((yes, no) => { const r = new FileReader(); r.onload = () => yes(String(r.result).split(",")[1] ?? ""); r.onerror = () => no(new Error("read")); r.readAsDataURL(file); });

export type EmailContext = {
  team: TeamId; /** What the email belongs to, such as the campaign's name. */ title: ReactNode; /** Where Back and Escape lead. */ back: string; /** "Saved", "Saving…" */ state?: string;
  /** For the previews. */ subject?: string; preview?: string; /** Addresses of the pictures already in it, by file. */ pictures?: Record<string, string>;
  /** Buttons at the top right, such as "Send a test" and "Done". */ actions?: ReactNode; /** Said above the email, such as a failed save. */ notice?: ReactNode; /** Why it can't be changed now. */ readOnly?: string;
};
/** `doc` is null until the email is started: then it offers layouts to begin with. Every change goes to `onChange` at once; saving is up to whoever shows it. To put in another email, such as someone else's version, give it a new `key`. */
export function EmailEditor({ doc, onChange, context }: { doc: EmailDoc | null; onChange: (doc: EmailDoc) => void; context: EmailContext }) {
  return <FieldWords team={context.team}><Inside doc={doc} onChange={onChange} context={context} /></FieldWords>;
}

function Inside({ doc, onChange, context: c }: { doc: EmailDoc | null; onChange: (doc: EmailDoc) => void; context: EmailContext }) {
  const { around, look, ready } = useAround(c.team), narrow = useNarrow(900), [id, setId] = useState<string | null>(null), [mode, setMode] = useState<"edit" | "desktop" | "phone">("edit"), [past, setPast] = useState<Past>(START), [mine, setPictures] = useState<Record<string, string>>({}), pictures = { ...c.pictures, ...mine }, [drop, setDrop] = useState<Spot | null>(null), falls = useRef<Spot | null>(null);
  const [upload, setUpload] = useState<{ name: string; spot: Spot } | null>(null), [problem, setProblem] = useState<string | null>(null), file = useRef<HTMLInputElement>(null), wants = useRef<{ spot: Spot } | { swap: string } | null>(null), root = useRef<HTMLDivElement>(null), focus = useRef<string | null>(null);
  const now = useRef(doc), steps = useRef(past), shut = Boolean(c.readOnly);
  useEffect(() => { now.current = doc; }, [doc]);
  const put = useCallback((next: EmailDoc, key = "") => { const was = now.current; if (shut || next === was) return; if (was) { steps.current = keep(steps.current, was, key, Date.now()); setPast(steps.current); } now.current = next; onChange(next); }, [onChange, shut]);
  const step = useCallback((way: typeof undo) => { const r = now.current && !shut ? way(steps.current, now.current) : null; if (!r) return; steps.current = r.past; setPast(r.past); now.current = r.doc; onChange(r.doc); }, [onChange, shut]);
  // The whole editor has one memory of steps, so the keys are taken before a text field or the page uses them.
  useEffect(() => {
    const key = (e: KeyboardEvent) => { const t = e.target as Node, mine = t === document.body || root.current?.contains(t); if (!mine || !(e.metaKey || e.ctrlKey) || e.altKey) return; const k = e.key.toLowerCase(), way = k === "z" ? (e.shiftKey ? redo : undo) : k === "y" && e.ctrlKey ? redo : null; if (way) { e.preventDefault(); e.stopPropagation(); step(way); } };
    addEventListener("keydown", key, true); return () => removeEventListener("keydown", key, true);
  }, [step]);
  const hold = (x: string) => root.current?.querySelector<HTMLElement>(`[data-block="${x}"]`)?.focus();
  useEffect(() => { if (focus.current) { hold(focus.current); focus.current = null; } });

  const add = (type: Type, spot: Spot) => {
    const d = now.current; if (!d || shut) return; setProblem(null);
    if (type === "picture") { wants.current = { spot }; file.current?.click(); return; }
    const b = make(type); put(insert(d, spot, b)); setId(b.id); focus.current = b.id;
  };
  const remove = (x: string) => {
    const f = now.current && find(now.current, x); if (!f) return;
    const list = (now.current && f.spot.list === MAIN ? now.current.blocks : []), next = list[f.spot.at + 1] ?? list[f.spot.at - 1];
    put(take(now.current!, x)); setId(next?.id ?? null); focus.current = next?.id ?? null;
    undoable({ text: `Deleted ${titleOf(f.block.type).toLowerCase()}.`, undo: async () => { if (now.current && !find(now.current, x)) { put(insert(now.current, f.spot, f.block)); setId(x); } } });
  };
  const shift = (x: string, by: 1 | -1) => { if (now.current) { put(moveBy(now.current, x, by)); focus.current = x; } };
  const picked = async (f: File | undefined) => {
    const want = wants.current; wants.current = null; if (!f || !want || !now.current) return;
    if (!/^image\/(png|jpeg|gif)$/.test(f.type)) { setProblem("Use a JPG, PNG or GIF picture."); return; }
    if (f.size > MOST) { setProblem("That picture is over 2 MB. Make it smaller and try again."); return; }
    const at = "spot" in want ? want.spot : find(now.current, want.swap)?.spot; if (!at) return;
    setProblem(null); setUpload({ name: f.name, spot: at });
    try {
      const r = await call("campaigns.upload", { team: c.team, picture: await base64(f), name: f.name }); setPictures((p) => ({ ...p, [r.file]: r.url }));
      if ("swap" in want) put(change(now.current, want.swap, { file: r.file })); else { const b: Block = { id: newId(), type: "picture", file: r.file, alt: "" }, next = insert(now.current, at, b); put(find(next, b.id) ? next : insert(now.current, after(now.current, null, "picture"), b)); setId(b.id); }
    } catch (e) { setProblem(e instanceof Problem ? e.message : "The picture couldn’t be read. Try another one."); } finally { setUpload(null); }
  };
  const bad = doc ? problemsOf(doc) : [], of = (x: string) => bad.filter((p) => p.block === x), chosen = doc ? find(doc, id) : null;

  // The email

  const list = (blocks: Block[], key: string) => (
    <div data-list={key} className="min-w-0">
      {blocks.map((b, n) => <div key={b.id}>{!shut && <Between spot={{ list: key, at: n }} drop={drop} onAdd={add} />}{upload?.spot.list === key && upload.spot.at === n && <Uploading name={upload.name} />}{held(b, key)}</div>)}
      {upload?.spot.list === key && upload.spot.at >= blocks.length && <Uploading name={upload.name} />}{!shut && <Between spot={{ list: key, at: blocks.length }} drop={drop} onAdd={add} always={!blocks.length} />}
    </div>
  );
  const held = (b: Block, key: string) => {
    const on = id === b.id, wrong = of(b.id);
    return (
      <div data-block={b.id} tabIndex={0} role="group" aria-label={`${titleOf(b.type)}${wrong.length ? `. ${wrong.map((p) => p.text).join(" ")}` : ""}`}
        onFocus={(e) => { e.stopPropagation(); setId(b.id); }} onPointerDown={(e) => { e.stopPropagation(); setId(b.id); }}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          const stop = () => { e.preventDefault(); e.stopPropagation(); };
          if (e.key === "Enter") { const t = e.currentTarget.querySelector<HTMLElement>("[contenteditable=true]"); if (t) { stop(); t.focus(); } } else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) { stop(); shift(b.id, e.key === "ArrowUp" ? -1 : 1); } else if ((e.key === "Delete" || e.key === "Backspace") && !shut) { stop(); remove(b.id); } else if (e.key === "Escape") { stop(); setId(null); e.currentTarget.blur(); }
        }} className={cx("relative rounded-tiny outline-offset-4", on ? "outline-2 outline-sage" : wrong.length ? "outline-1 outline-dashed outline-amber" : "hover:outline-1 hover:outline-line-3")}>
        {on && !shut && <Grip onMove={(y) => { const els = [...(root.current?.querySelector(`[data-list="${key}"]`)?.children ?? [])].slice(0, (key === MAIN ? doc!.blocks.length : find(doc!, b.id)!.count)), at = els.filter((el) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2 < y; }).length; falls.current = { list: key, at }; setDrop(falls.current); }} onDone={(ok) => { const d = falls.current; falls.current = null; setDrop(null); if (ok && d && now.current) put(moveTo(now.current, b.id, d.at)); }} />}
        {draw(b, on)}
      </div>
    );
  };
  const draw = (b: Block, on: boolean): ReactNode => {
    const l = doc!.look, set = (part: object, word: string) => put(change(now.current!, b.id, part), `${b.id}.${word}`), leave = () => hold(b.id), align = (s?: Side) => ({ textAlign: s ?? ("left" as const) });
    switch (b.type) {
      case "text": return <div style={{ ["--link" as string]: l.link }} className="[&_a]:text-(--link)"><RichWords label="Text" active={on} off={shut} onLeave={leave} lines={b.lines} onChange={(lines) => set({ lines }, "text")} style={{ fontSize: 16, lineHeight: 1.55, ...align(b.side) }} /></div>;
      case "heading": return <LineWords label="Heading" placeholder="Heading" active={on} off={shut} onLeave={leave} value={b.text} onChange={(text) => set({ text }, "text")} style={align(b.side)} className={cx("mb-3 mt-2 font-bold leading-tight", b.size === "large" ? "text-[26px]" : "text-[19px]")} />;
      case "button": return <div className="mb-5 mt-2" style={align(b.side)}><LineWords label="Words on the button" placeholder="Button" active={on} off={shut} onLeave={leave} value={b.text} onChange={(text) => set({ text }, "text")} className="inline-block min-w-24 rounded-[8px] px-[22px] py-3 text-center text-[16px] font-semibold" box={{ background: l.button, color: inkOn(l.button) }} /></div>;
      case "picture": return pictures[b.file] ? <img src={pictures[b.file]} alt={b.alt} className="mb-4 block h-auto w-full rounded-[6px]" /> : <div className="mb-4 grid h-32 place-items-center rounded-[6px] bg-surface-2 text-meta text-fg-2">This picture can’t be shown</div>;
      case "line": return <hr className="mb-6 mt-4 border-0 border-t border-[#dddddd]" />;
      case "space": return <div style={{ height: { small: 12, medium: 28, large: 56 }[b.size] }} />;
      case "columns": return <div className="grid gap-5 sm:grid-cols-2">{b.columns.map((x, i) => <div key={i} className="min-w-0 rounded-tiny outline-1 outline-dashed outline-line-2 outline-offset-4">{list(x as Block[], `${b.id}:${i}`)}</div>)}</div>;
    }
  };

  const paper = doc && (
    <div className="mx-auto w-full max-w-[680px] px-3 pb-24 pt-14 sm:px-10" onPointerDown={() => setId(null)}>
      <div className="theme-light rounded-[8px] bg-white text-[#1c1c1a] shadow-sm" style={{ fontFamily: doc.look.type === "serif" ? SERIF : SANS }}>
        <div className="px-5 pb-4 pt-8 sm:px-8">
          {doc.look.logo && around.logo && <img src={around.logo} alt={around.company} className="mb-6 block h-9 w-auto" />}
          {list(doc.blocks, MAIN)}
        </div>
        <div data-block={FOOT} tabIndex={0} role="group" aria-label="Footer. Always last." onFocus={() => setId(FOOT)} onPointerDown={(e) => { e.stopPropagation(); setId(FOOT); }} className={cx("border-t border-[#e6e6e2] px-5 pb-7 pt-4 text-[13px] leading-normal text-[#666660] outline-offset-[-2px] sm:px-8", id === FOOT && "outline-2 outline-sage")}>
          {doc.foot || `You get this because you agreed to email from ${around.company}.`}<br />{around.company}, {around.postal.replace(/\r?\n/g, ", ")}<br /><span className="underline">Unsubscribe</span> · <span className="underline">Choose what you get</span>
        </div>
      </div>
    </div>
  );
  const begin = (which: (typeof LAYOUTS)[number]["id"]) => { const was = now.current, next = layout(which, was?.look ?? look); put(next); setId(null); if (was?.blocks.length) undoable({ text: "Started again from a layout.", undo: async () => put(was) }); };
  const left = doc && (
    <div className="flex flex-col gap-5 p-3">
      <section><h2 className="px-2 pb-1 text-caption text-fg-3">Add</h2>{TYPES.map((t) => <button key={t.id} type="button" disabled={shut || Boolean(upload)} onClick={() => add(t.id, after(doc, id, t.id))} className="flex h-8 w-full items-center gap-2.5 rounded-control px-2 text-left hover:bg-hover disabled:opacity-45 max-sm:h-11"><Icon name={t.icon} size={13} className="text-fg-2" />{t.title}</button>)}</section>
      <LookPanel look={doc.look} hasLogo={Boolean(around.logo)} off={shut} onChange={(l) => put({ ...now.current!, look: l }, "look")} />
      <section><h2 className="px-2 pb-1 text-caption text-fg-3">Layouts</h2>{LAYOUTS.map((l) => <button key={l.id} type="button" disabled={shut} onClick={() => begin(l.id)} title={l.note} className="flex h-8 w-full items-center rounded-control px-2 text-left hover:bg-hover disabled:opacity-45 max-sm:h-11">{l.title}</button>)}<p className="px-2 pt-1 text-meta text-fg-2">A layout replaces what’s in the email. You can undo it.</p></section>
    </div>
  );
  const right = doc && (
    <div className="flex flex-col gap-4 p-4">
      {id === FOOT ? <><h2 className="text-section-title">Footer</h2><Line label="Sentence above the address"><TextArea label="Sentence above the address" maxLength={500} disabled={shut} placeholder={`You get this because you agreed to email from ${around.company}.`} value={doc.foot ?? ""} onChange={(foot) => put({ ...now.current!, foot: foot || undefined }, "foot")} /></Line><p className="text-meta text-fg-2">The postal address and the two links are always there, because the law asks for them. The address is in Settings, Consent.</p></>
        : !chosen ? <><h2 className="text-section-title">Nothing chosen</h2><p className="text-fg-2">Choose a block to change it, or add one.</p>{bad.length > 0 && <div className="flex flex-col gap-1.5"><h3 className="font-medium">Worth a look</h3>{bad.map((p, n) => <button key={n} type="button" disabled={!p.block} onClick={() => { setId(p.block); focus.current = p.block; }} className={cx("flex items-start gap-2 rounded-chip py-0.5 text-left", p.stops ? "text-red" : "text-amber")}><Icon name="triangle-exclamation" size={12} className="mt-1" />{p.text}</button>)}</div>}</>
          : <><h2 className="text-section-title">{titleOf(chosen.block.type)}</h2>{of(chosen.block.id).map((p) => <Notice key={p.text} tone={p.stops ? "red" : "amber"} text={p.text} />)}
            <Settings key={chosen.block.id} b={chosen.block} off={shut} set={(part, word) => put(change(now.current!, chosen.block.id, part), `${chosen.block.id}.${word}`)} onSwap={() => { wants.current = { swap: chosen.block.id }; file.current?.click(); }} />
            {!shut && <div className="flex flex-col gap-1.5 border-t border-line-2 pt-4"><Button icon="arrow-up" disabled={chosen.spot.at === 0} onClick={() => shift(chosen.block.id, -1)}>Move up</Button><Button icon="arrow-down" disabled={chosen.spot.at === chosen.count - 1} onClick={() => shift(chosen.block.id, 1)}>Move down</Button><Button icon="trash" onClick={() => remove(chosen.block.id)} className="text-red">Delete</Button></div>}</>}
    </div>
  );
  return (
    <div ref={root}>
      <input ref={file} type="file" accept="image/png,image/jpeg,image/gif" tabIndex={-1} aria-hidden className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; void picked(f); }} />
      <Workspace title={c.title} back={c.back} state={c.state} names={["Add", "Settings"]} left={mode === "edit" ? left : null} right={mode === "edit" ? right : null}
        actions={<>{doc && <>{!shut && <div className="flex"><IconButton name="rotate-left" title="Undo" kind="ghost" disabled={!past.back.length} onClick={() => step(undo)} /><IconButton name="rotate-left" title="Do it again" kind="ghost" disabled={!past.on.length} onClick={() => step(redo)} className="-scale-x-100" /></div>}<Segmented label="Show" value={mode} options={[{ id: "edit", title: shut ? "Blocks" : "Edit" }, { id: "desktop", title: narrow ? "" : "Desktop", icon: "laptop" }, { id: "phone", title: narrow ? "" : "Phone", icon: "mobile" }]} onChange={setMode} /></>}{c.actions}</>}>
        {(c.notice || c.readOnly || problem) && <div className="sticky top-0 z-20 flex flex-col gap-2 p-3">{c.notice}{c.readOnly && <Notice tone="amber" text={c.readOnly} />}{problem && <Notice text={problem}><button type="button" aria-label="Close" onClick={() => setProblem(null)} className="grid size-5 place-items-center"><Icon name="xmark" size={11} /></button></Notice>}</div>}
        {!doc ? <Layouts off={shut || !ready} onPick={begin} /> : mode === "edit" ? paper : (
          <div className="flex h-full min-h-100 flex-col items-center gap-2 p-4"><p className="text-meta text-fg-2">As it’s sent, shown with your own name.</p><EmailFrame title={`The email on a ${mode === "phone" ? "phone" : "computer"}`} html={htmlOf(doc, c.subject ?? "", c.preview ?? "", around, pictures)} className={cx("min-h-0 w-full flex-1 rounded-card border border-line-2", mode === "phone" ? "max-w-[360px]" : "max-w-[680px]")} /></div>
        )}
      </Workspace>
    </div>
  );
}

const Uploading = ({ name }: { name: string }) => <div className="mb-4 rounded-[6px] border border-dashed border-line-3 p-4" style={{ fontFamily: "var(--font-sans)" }}><Job text={`Uploading ${name}`} done={0} total={null} /></div>;
function Between({ spot, drop, onAdd, always }: { spot: Spot; drop: Spot | null; onAdd: (t: Type, s: Spot) => void; always?: boolean }) {
  const here = drop?.list === spot.list && drop.at === spot.at;
  return (
    <div className={cx("relative z-5 flex items-center justify-center", always ? "py-3" : "-my-2 h-4")}>
      {here && <span aria-hidden className="absolute inset-x-0 top-1/2 h-0.5 rounded-full bg-leaf" />}
      <Menu align="start" trigger={<button type="button" aria-label="Add a block here" className={cx("grid place-items-center rounded-full border border-line-3 bg-surface text-fg-2 shadow-xs hover:text-fg", always ? "size-8" : "size-5 opacity-0 hover:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100 max-sm:hidden")}><Icon name="plus" size={10} /></button>} items={TYPES.filter((t) => fits(spot.list, t.id)).map((t) => ({ title: t.title, icon: t.icon, onClick: () => onAdd(t.id, spot) }))} />
    </div>
  );
}
function Grip({ onMove, onDone }: { onMove: (y: number) => void; /** false when it was given up. */ onDone: (ok: boolean) => void }) {
  const down = useRef(false), end = (ok: boolean) => { if (down.current) { down.current = false; onDone(ok); } };
  return <span aria-hidden title="Drag to move" onPointerDown={(e) => { e.preventDefault(); down.current = true; e.currentTarget.setPointerCapture(e.pointerId); }} onPointerMove={(e) => { if (down.current) onMove(e.clientY); }} onPointerUp={() => end(true)} onPointerCancel={() => end(false)} className="absolute -left-7 top-0 hidden h-7 w-5 cursor-grab touch-none place-items-center rounded-tiny text-fg-3 hover:bg-hover hover:text-fg active:cursor-grabbing sm:grid"><Icon name="grip-dots-vertical" size={12} /></span>;
}
const Line = ({ label, note, children }: { label: string; note?: string; children: ReactNode }) => <div className="flex flex-col gap-1.5"><span className="font-medium">{label}</span>{children}{note && <span className="text-meta text-fg-2">{note}</span>}</div>;
function Settings({ b, set, onSwap, off }: { b: Block; set: (part: object, word: string) => void; onSwap: () => void; off: boolean }) {
  const side = "side" in b || b.type === "text" || b.type === "heading" || b.type === "button" ? <Line label="Side"><Segmented label="Side" value={("side" in b && b.side) || "left"} options={[{ id: "left", title: "Left" }, { id: "center", title: "Middle" }, { id: "right", title: "Right" }] as const} onChange={(x) => set({ side: x }, "side")} /></Line> : null;
  const goes = (value: string, need: boolean) => <Line label={need ? "Goes to" : "Link, if you like"}><Field label="Goes to" placeholder="https://" maxLength={2000} disabled={off} value={value} onChange={(link) => set({ link: link || (need ? "" : undefined) }, "link")} error={value && !goodLink(value) ? "That doesn’t look like a web address." : undefined} /></Line>;
  if (off) return null;
  switch (b.type) {
    case "text": return <><p className="text-fg-2">Press Enter or click in the text to write. Bold, links, lists and fields are above it.</p>{side}</>;
    case "heading": return <><Line label="Size"><Segmented label="Size" value={b.size} options={[{ id: "large", title: "Large" }, { id: "small", title: "Small" }] as const} onChange={(size) => set({ size }, "size")} /></Line>{side}</>;
    case "button": return <><p className="text-fg-2">Click the button in the email to change its words.</p>{goes(b.link, true)}{side}</>;
    case "picture": return <><Line label="What is in the picture?" note="Said to people who can’t see it, and shown when pictures are off."><TextArea label="What is in the picture?" placeholder="Our team in front of the new office" maxLength={500} rows={3} value={b.alt} onChange={(alt) => set({ alt }, "alt")} /></Line>{goes(b.link ?? "", false)}<Button icon="image" onClick={onSwap}>Change the picture</Button></>;
    case "space": return <Line label="Height"><Segmented label="Height" value={b.size} options={[{ id: "small", title: "Small" }, { id: "medium", title: "Medium" }, { id: "large", title: "Large" }] as const} onChange={(size) => set({ size }, "size")} /></Line>;
    case "columns": return <p className="text-fg-2">Each side holds text, pictures and buttons. On a phone the right side goes under the left.</p>;
    case "line": return null;
  }
}
function LookPanel({ look, hasLogo, onChange, off }: { look: Look; hasLogo: boolean; onChange: (l: Look) => void; off: boolean }) {
  return (
    <section className="flex flex-col gap-2.5"><h2 className="px-2 text-caption text-fg-3">Look</h2>
      <div className="flex flex-col gap-2.5 px-2">{hasLogo ? <Check label="Show our logo" on={look.logo} onChange={(logo) => { if (!off) onChange({ ...look, logo }); }} /> : <p className="text-meta text-fg-2">Add a logo in Settings, Branding to show it at the top.</p>}
        <Colour label="Buttons" value={look.button} off={off} onChange={(button) => onChange({ ...look, button })} /><Colour label="Links" value={look.link} off={off} onChange={(link) => onChange({ ...look, link })} />
        <Segmented label="Type" value={look.type} options={[{ id: "sans", title: "Sans" }, { id: "serif", title: "Serif" }] as const} onChange={(type) => { if (!off) onChange({ ...look, type }); }} /></div>
    </section>
  );
}
function Colour({ label, value, onChange, off }: { label: string; value: string; onChange: (v: string) => void; off: boolean }) {
  const [typed, setTyped] = useState(value); useEffect(() => setTyped(value), [value]); const ok = (v: string) => /^#[0-9a-f]{6}$/i.test(v);
  return <div className="flex items-center gap-2"><span className="flex-1">{label}</span><span aria-hidden className="size-6 rounded-chip border border-line-2" style={{ background: value }} /><Field label={`Colour of ${label.toLowerCase()}`} value={typed} maxLength={7} spellCheck={false} disabled={off} aria-invalid={!ok(typed) || undefined} onChange={(v) => { setTyped(v); if (ok(v) && v.toLowerCase() !== value) onChange(v.toLowerCase()); }} onBlur={() => { if (!ok(typed)) setTyped(value); }} className={cx("!w-24 font-mono", !ok(typed) && "!border-red")} /></div>;
}
const Layouts = ({ onPick, off }: { onPick: (id: (typeof LAYOUTS)[number]["id"]) => void; off: boolean }) => (
  <div className="mx-auto flex max-w-[860px] flex-col items-center gap-5 px-4 py-14"><h2 className="text-title">How do you want to start?</h2>
    <div className="grid w-full grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-3">{LAYOUTS.map((l) => <button key={l.id} type="button" disabled={off} onClick={() => onPick(l.id)} className="flex flex-col gap-3 rounded-card border border-line-2 bg-surface p-3 text-left hover:border-line-3 disabled:opacity-45"><span aria-hidden className="flex h-40 flex-col gap-2 rounded-chip bg-surface-2 p-4">{l.id !== "letter" && l.id !== "empty" && <span className={cx("h-3 w-3/4 rounded-tiny bg-line-3", l.id === "announcement" && "mt-6 self-center")} />}{l.id !== "empty" && [100, 90, 70].slice(l.id === "announcement" ? 1 : 0).map((w) => <span key={w} className={cx("h-1.5 rounded-full bg-line-2", l.id === "announcement" && "self-center")} style={{ width: `${w}%` }} />)}{l.id === "news" && <span className="mt-2 h-2.5 w-1/2 rounded-tiny bg-line-3" />}{l.id === "news" && <span className="h-1.5 w-full rounded-full bg-line-2" />}{(l.id === "news" || l.id === "announcement") && <span className={cx("mt-2 h-5 w-16 rounded-chip bg-leaf", l.id === "announcement" && "self-center")} />}{l.id === "empty" && <Icon name="plus" size={18} className="m-auto text-fg-3" />}</span><span><span className="block font-medium">{l.title}</span><span className="block text-meta text-fg-2">{l.note}</span></span></button>)}</div>
  </div>
);
