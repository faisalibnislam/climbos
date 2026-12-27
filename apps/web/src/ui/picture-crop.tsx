"use client";
// Choosing a picture of a person or a team: the file is opened here, cropped by hand and sent as a small square.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { useAct } from "@/lib/call";
import { type Crop, MOST_ZOOM, moved, sideOf, turned, whole, zoomed } from "@/lib/crop";
import { Button, cx, Sheet, Slider, Waiting } from "./kit";
import { emptyFile } from "@/lib/empty-file";

const TYPES = ["image/png", "image/jpeg", "image/webp"];
/** What is kept of the longest side while cropping, and the square that is sent. The server draws it again, smaller. */
const LONGEST = 2400, SENT = 512, DRAWN = 640;
type View = { picture: HTMLCanvasElement; crop: Crop };

function canvasOf(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width)); canvas.height = Math.max(1, Math.round(height));
  return { canvas, ctx: canvas.getContext("2d")! };
}
async function opened(file: File): Promise<View> {
  if (!TYPES.includes(file.type)) throw new Error("Use a PNG, JPEG or WebP picture.");
  const none = emptyFile(file);
  if (none) throw new Error(none);
  if (file.size > 20_000_000) throw new Error("Use a picture under 20 MB.");
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error("That picture can’t be opened. Try another."); });
  const by = Math.min(1, LONGEST / Math.max(bitmap.width, bitmap.height)), { canvas, ctx } = canvasOf(bitmap.width * by, bitmap.height * by);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return { picture: canvas, crop: whole(canvas.width, canvas.height) };
}
function quarter({ picture: p, crop }: View): View {
  const { canvas, ctx } = canvasOf(p.height, p.width);
  ctx.translate(0, canvas.height); ctx.rotate(-Math.PI / 2); ctx.drawImage(p, 0, 0);
  return { picture: canvas, crop: turned(p.width, crop) };
}
function paint(on: HTMLCanvasElement, { picture: p, crop }: View) {
  const ctx = on.getContext("2d"), side = sideOf(p.width, p.height, crop);
  if (!ctx) return;
  ctx.imageSmoothingQuality = "high";
  ctx.clearRect(0, 0, on.width, on.height);
  ctx.drawImage(p, crop.x - side / 2, crop.y - side / 2, side, side, 0, 0, on.width, on.height);
}
/** The cut as Base64, as the server takes it. A browser that can't write WebP, such as Safari, sends a PNG. */
async function cutOut(view: View): Promise<string> {
  const { canvas } = canvasOf(SENT, SENT);
  paint(canvas, view);
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/webp", 0.92));
  if (!blob) throw new Error("no picture");
  return await new Promise<string>((done, fail) => { const r = new FileReader(); r.onload = () => done(String(r.result).split(",")[1] ?? ""); r.onerror = fail; r.readAsDataURL(blob); });
}

/** A picture to choose, crop, change or remove. `face` draws it as it is now, and `round` crops it for a circle. `save` gets Base64, or null to remove it. */
export function PictureField({ picture, face, round, save }: { picture: string | null; face: (picture: string | null) => ReactNode; round?: boolean; save: (data: string | null) => Promise<void> }) {
  const file = useRef<HTMLInputElement>(null), [view, setView] = useState<View | null>(null), [first, setFirst] = useState<View | null>(null), [wrong, setWrong] = useState<string | null>(null), [opening, setOpening] = useState(false), { busy, error, setError, act } = useAct();
  const pick = async (f: File | undefined) => {
    if (!f) return;
    setWrong(null); setError(null); setOpening(true);
    try { const v = await opened(f); setFirst(v); setView(v); } catch (e) { setWrong(e instanceof Error ? e.message : "That picture can’t be opened. Try another."); } finally { setOpening(false); }
  };
  return (
    <div className="flex shrink-0 flex-col items-end gap-2">
      <div className="flex items-center gap-2">
        {face(picture)}
        <input ref={file} type="file" accept={TYPES.join()} hidden onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} />
        <Button disabled={busy || opening} onClick={() => file.current?.click()}>{picture ? "Change…" : "Choose…"}</Button>
        {picture && <Button kind="ghost" disabled={busy || opening} onClick={() => void act(() => save(null))}>Remove</Button>}
      </div>
      {opening && <Waiting text="Opening the picture…" className="w-48" />}
      {busy && !view && <Waiting text="Removing the picture…" className="w-48" />}
      {(wrong ?? (view ? null : error)) && <p className="text-meta text-red">{wrong ?? error}</p>}
      {view && first && <CropSheet view={view} first={first} onChange={setView} round={round} busy={busy} error={error} onClose={() => { if (!busy) { setView(null); setError(null); } }}
        onSave={() => void act(async () => save(await cutOut(view))).then((done) => { if (done) setView(null); })} />}
    </div>
  );
}

type Change = (next: (w: number, h: number, c: Crop) => Crop) => void;
function CropSheet({ view, first, onChange, round, busy, error, onClose, onSave }: { view: View; /** As it was opened, for Reset. */ first: View; onChange: (change: (v: View | null) => View | null) => void; round?: boolean; busy: boolean; error: string | null; onClose: () => void; onSave: () => void }) {
  const { crop } = view, touched = view.picture !== first.picture || crop.zoom !== first.crop.zoom || crop.x !== first.crop.x || crop.y !== first.crop.y;
  const change: Change = (next) => { if (!busy) onChange((v) => v && { ...v, crop: next(v.picture.width, v.picture.height, v.crop) }); };
  return (
    <Sheet open title="Crop the picture" width="max-w-[380px]" onClose={onClose} onSubmit={() => { if (!busy) onSave(); }} footer={<>
      <Button kind="ghost" className="mr-auto" disabled={busy || !touched} onClick={() => onChange(() => first)}>Reset</Button>
      <Button disabled={busy} onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={busy}>Save</Button>
    </>}>
      <div className="flex flex-col gap-4">
        <Stage view={view} change={change} round={round} />
        <div className="flex items-center gap-4">
          <span className="text-fg-2">Zoom</span>
          <Slider label="Zoom" className="flex-1" max={100} disabled={busy} value={Math.round(((crop.zoom - 1) / (MOST_ZOOM - 1)) * 100)} valueText={`${Math.round(crop.zoom * 100)}%`} onChange={(v) => change((w, h, c) => zoomed(w, h, c, 1 + (v / 100) * (MOST_ZOOM - 1)))} />
          <Button icon="rotate-left" disabled={busy} onClick={() => onChange((v) => v && quarter(v))}>Turn</Button>
        </div>
        {busy && <Waiting text="Saving the picture…" />}
        {error && <p role="alert" className="text-meta text-red">{error}</p>}
      </div>
    </Sheet>
  );
}

/** The box with the picture in it. A part of its own, since what is in a dialog appears after the dialog does, and it is drawn once it is there. */
function Stage({ view, change, round }: { view: View; change: Change; round?: boolean }) {
  const box = useRef<HTMLDivElement>(null), drawn = useRef<HTMLCanvasElement>(null), hands = useRef(new Map<number, { x: number; y: number }>());
  const now = useRef(change);
  useLayoutEffect(() => { now.current = change; if (drawn.current) paint(drawn.current, view); });
  // React listens to the wheel without being able to stop the page from scrolling, so this one is added by hand. A pinch on a trackpad arrives as a wheel with Control.
  useEffect(() => {
    const e = box.current;
    if (!e) return;
    const wheel = (w: WheelEvent) => {
      w.preventDefault();
      const r = e.getBoundingClientRect(), by = Math.exp(-w.deltaY * (w.ctrlKey ? 0.01 : 0.002));
      now.current((a, b, c) => zoomed(a, b, c, c.zoom * by, { x: (w.clientX - r.left) / r.width, y: (w.clientY - r.top) / r.height }));
    };
    e.addEventListener("wheel", wheel, { passive: false });
    return () => e.removeEventListener("wheel", wheel);
  }, []);
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const was = hands.current.get(e.pointerId);
    if (!was) return;
    const r = e.currentTarget.getBoundingClientRect(), other = [...hands.current].find(([id]) => id !== e.pointerId)?.[1], is = { x: e.clientX, y: e.clientY };
    hands.current.set(e.pointerId, is);
    if (!other) return change((w, h, c) => moved(w, h, c, is.x - was.x, is.y - was.y, r.width));
    // Two fingers: the space between them zooms, and their middle moves the picture.
    const far = (a: { x: number; y: number }) => Math.max(1, Math.hypot(a.x - other.x, a.y - other.y)), by = far(is) / far(was), at = { x: ((is.x + other.x) / 2 - r.left) / r.width, y: ((is.y + other.y) / 2 - r.top) / r.height };
    change((w, h, c) => zoomed(w, h, moved(w, h, c, (is.x - was.x) / 2, (is.y - was.y) / 2, r.width), c.zoom * by, at));
  };
  const lift = (e: PointerEvent<HTMLDivElement>) => { hands.current.delete(e.pointerId); };
  const key = (e: KeyboardEvent) => {
    const step = e.shiftKey ? 40 : 10, by = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[e.key];
    if (by) change((w, h, c) => moved(w, h, c, by[0]!, by[1]!, 300));
    else if (e.key === "+" || e.key === "=" || e.key === "-") change((w, h, c) => zoomed(w, h, c, c.zoom * (e.key === "-" ? 1 / 1.15 : 1.15)));
    else return;
    e.preventDefault();
  };
  return (
    <div ref={box} data-crop tabIndex={0} role="group" aria-label="Your picture. Drag it, or use the arrow keys to move it and plus and minus to zoom"
      className={cx("relative aspect-square w-full cursor-grab touch-none overflow-hidden rounded-card outline-offset-2 select-none focus-visible:outline-2 focus-visible:outline-sage active:cursor-grabbing", round ? "bg-lime-soft" : "bg-white")}
      onPointerDown={(e) => { if (e.button) return; e.currentTarget.setPointerCapture?.(e.pointerId); hands.current.set(e.pointerId, { x: e.clientX, y: e.clientY }); }} onPointerMove={move} onPointerUp={lift} onPointerCancel={lift} onLostPointerCapture={lift} onKeyDown={key}>
      <canvas ref={drawn} width={DRAWN} height={DRAWN} className="pointer-events-none size-full" />
      <span aria-hidden className={cx("pointer-events-none absolute inset-0 border border-black/15", round ? "rounded-full shadow-[0_0_0_999px_rgb(0_0_0/0.5)]" : "rounded-card")} />
    </div>
  );
}
