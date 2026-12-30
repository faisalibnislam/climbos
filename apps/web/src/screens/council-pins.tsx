"use client";
// The Design council, the pictures of a review with the numbers of the points on them. A number opens its point, and a point shows its place here. Which number stands where is decided in the engine, so the shared page shows the same.
import { WORDS_NAMED } from "@climbos/engine";
import { pinsOn, placesOfPoint, pointAt, POST_PLACES, postWords, seenSaid, wholeOn, wordsPlace, type Box, type NumberedPoint, type PointPlace, type Seen } from "@climbos/engine/council-parts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button, cx, IconButton, Select, Sheet, Waiting } from "@/ui/kit";
import { useApp } from "./app";
import type { StoredCouncil } from "./council-list";

/** A point and which of its places is meant. `n` counts, so that the same one can be shown again. */
export type At = { ref: string; place: number; n: number };
/** The pictures that are there, with what is known of each. */
export const picturesOf = (r: Pick<StoredCouncil, "material" | "shots">): Seen[] => r.material.shots.filter((s) => r.shots.includes(s.id));
export const pictureSrc = (uuid: string, team: string, id: string) => `/api/council/${uuid}/${id}?team=${team}`;
/** The place that is shown now. */
export const placeAt = (r: Pick<StoredCouncil, "takes">, at: At | null): PointPlace | null => { const p = at && pointAt(r.takes, at.ref); return p ? placesOfPoint(p.point)[at.place] ?? null : null; };

// A pin is dark with a light edge and a dark one around that, and so is the frame of its spot: one of the two shows on any picture. In the app's own light and dark they look the same, as pictures do.
const pin = "grid size-6 shrink-0 place-items-center rounded-full border-2 border-white bg-[#161815] text-[12px] font-bold leading-none tabular-nums text-white shadow-[0_0_0_1.5px_#161815,0_2px_6px_#00000059]";
/** The number of a point, as it stands on the pictures. */
export const PinNumber = ({ n }: { n: number }) => <span aria-hidden className={pin}>{n}</span>;
const called = (p: NumberedPoint) => `Point ${p.n}: ${p.point.title}`;
/** Which of a point's places a pin stands for. A point can stand twice on one picture. */
function placed(all: ReturnType<typeof pinsOn>, id: string) {
  const met = new Map<string, number>();
  return all.map((p) => { const nth = met.get(p.ref) ?? 0; met.set(p.ref, nth + 1); return { ...p, place: placesOfPoint(p.point).flatMap((x, i) => (x.shot === id && x.spot ? [i] : []))[nth]! }; });
}

/** An element and how wide it is, 0 while nobody knows. It hears of the element itself, since a sheet draws what is in it a moment later. */
function useWidth() {
  const [box, set] = useState<HTMLElement | null>(null), [width, setWidth] = useState(0);
  useLayoutEffect(() => { if (!box) return; const read = () => setWidth(box.clientWidth); read(); const seen = new ResizeObserver(read); seen.observe(box); return () => seen.disconnect(); }, [box]);
  return { box, set, width };
}
/** How far the middle of a pin stays from the edge of its picture, in pixels. */
const EDGE = 14;
/** One picture with what stands on it, `width` pixels wide. */
function Board({ s, src, name, list, at, spot, width, onPin }: { s: Seen; src: string; name: string; list: readonly NumberedPoint[]; at: At | null; /** What is framed. */ spot: Box | null; width: number; onPin: (ref: string, place: number) => void }) {
  const tall = (width * s.height) / s.width, within = (v: number, most: number) => Math.round(Math.min(Math.max(v, EDGE), Math.max(EDGE, most - EDGE)));
  const [state, setState] = useState<"coming" | "there" | "lost">("coming"), img = useRef<HTMLImageElement>(null);
  // One that the browser had already is there before anybody listens.
  useEffect(() => { const i = img.current; if (i?.complete && i.naturalWidth) setState("there"); }, []);
  return (
    <div className="relative mx-auto overflow-hidden rounded-control border border-line-2 bg-surface" style={{ width, aspectRatio: `${s.width}/${s.height}` }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {state !== "lost" && <img ref={img} src={src} alt={name} onLoad={() => setState("there")} onError={() => setState("lost")} className="absolute inset-0 size-full" draggable={false} />}
      {state === "coming" && <div className="absolute inset-x-4 top-4"><Waiting text="Loading the picture" /></div>}
      {state === "lost" && <p className="absolute inset-x-4 top-12 text-center text-fg-2">This picture couldn’t be loaded. The points still stand in the list.</p>}
      {spot && <i data-spot aria-hidden className="pointer-events-none absolute box-content min-h-1.5 min-w-1.5 rounded-tiny border-2 border-white shadow-[0_0_0_1.5px_#161815,inset_0_0_0_1.5px_#161815]" style={{ left: `calc(${spot.x * 100}% - 5px)`, top: `calc(${spot.y * 100}% - 5px)`, width: `${spot.w * 100}%`, height: `${spot.h * 100}%`, padding: 3 }} />}
      {placed(pinsOn(list, s, width), s.id).map((p) => { const on = at?.ref === p.ref && at.place === p.place; return <button key={`${p.ref}${p.place}`} type="button" data-pin data-ref={p.ref} data-place={p.place} aria-label={called(p)} aria-current={on || undefined} title={p.point.title} onClick={() => onPin(p.ref, p.place)}
        className={cx("absolute -translate-1/2 rounded-full after:absolute after:-inset-0.5 after:rounded-full focus-visible:z-20 focus-visible:outline-3", on ? "z-10" : "hover:z-10")} style={{ left: within(p.x * width + p.dx, width), top: within(p.y * tall + p.dy, tall) }}><span className={cx(pin, on && "!bg-lime !text-lime-ink")}>{p.n}</span></button>; })}
    </div>
  );
}
/** How wide a picture is drawn where there is this much room: a phone isn't blown up to the size of a desk, and a small logo stays small. */
export const drawn = (s: Seen, room: number) => Math.min(room, s.device === "desktop" ? room : s.device === "phone" ? Math.min(s.width, 340) : s.height > s.width * 1.3 ? Math.min(Math.max(200, s.width), 380) : Math.max(200, s.width));
/** Brings a spot into the middle of the box that scrolls it, unless it is in sight. At once: a glide over a very tall picture is cut short when the page itself moves to the point. */
function useSpotInView(b: HTMLElement | null, s: Seen, at: At | null, spot: Box | null, /** What the picture is drawn at, or 0 while nobody knows. */ width: number) {
  useEffect(() => {
    if (!b || !spot || !width) return;
    const top = (spot.y * width * s.height) / s.width, tall = (spot.h * width * s.height) / s.width, left = spot.x * width, wide = spot.w * width;
    if (top < b.scrollTop + 30 || top + tall > b.scrollTop + b.clientHeight - 10) b.scrollTop = top + tall / 2 - b.clientHeight / 2;
    if (left < b.scrollLeft || left + wide > b.scrollLeft + b.clientWidth) b.scrollLeft = left + wide / 2 - b.clientWidth / 2;
  }, [at?.n, s.id, b, width]); // eslint-disable-line react-hooks/exhaustive-deps -- only when something else is shown, or it is drawn in another size
}

/** The picture that is shown, the way to the others, and what is said about all of it. */
export function CouncilPictures({ r, list, shown, at, low, onShown, onPin }: { r: StoredCouncil; /** Something stands below it that should be seen too. */ low?: boolean; list: readonly NumberedPoint[]; /** The picture's name. */ shown: string; at: At | null; onShown: (id: string) => void; onPin: (ref: string, place: number) => void }) {
  const { team } = useApp(), all = picturesOf(r), n = Math.max(0, all.findIndex((s) => s.id === shown)), s = all[n], { set, width: room } = useWidth(), [scroller, setScroller] = useState<HTMLElement | null>(null), [large, setLarge] = useState(false), place = placeAt(r, at), spot = place && place.shot === s?.id ? place.spot : null, width = s ? drawn(s, Math.max(0, room) || 300) : 300;
  useSpotInView(scroller, s ?? { id: "", device: "picture", width: 1, height: 1, at: "top" }, at, spot, room ? width : 0);
  if (!s) return null;
  const name = seenSaid(s, all), whole = wholeOn(list, s), numbers = (x: Seen) => { const of = [...new Set([...pinsOn(list, x), ...wholeOn(list, x)].map((p) => p.n))].sort((a, b) => a - b); return of.length ? `${of.length === 1 ? "Point" : "Points"} ${of.join(", ")}` : "No points"; };
  return (
    <div data-picture={s.id} className="flex flex-col gap-2.5">
      <div className="flex items-center gap-1.5">
        {all.length > 1 && <IconButton name="chevron-left" kind="ghost" title="Previous picture" aria-disabled={!n || undefined} className={cx("!w-8", !n && "opacity-45")} onClick={() => { if (n) onShown(all[n - 1]!.id); }} />}
        {all.length > 1 ? <Select label="Picture" className="min-w-0 flex-1" value={s.id} options={all.map((x) => x.id)} title={(id) => seenSaid(all.find((x) => x.id === id)!, all)} note={(id) => numbers(all.find((x) => x.id === id)!)} onChange={onShown} /> : <p className="min-w-0 flex-1 truncate font-medium">{name}</p>}
        {all.length > 1 && <IconButton name="chevron-right" kind="ghost" title="Next picture" aria-disabled={n === all.length - 1 || undefined} className={cx("!w-8", n === all.length - 1 && "opacity-45")} onClick={() => { if (n < all.length - 1) onShown(all[n + 1]!.id); }} />}
        <IconButton name="magnifying-glass" title="Look at it large" onClick={() => setLarge(true)} />
      </div>
      <div ref={setScroller} tabIndex={0} role="group" aria-label={`${name}, with ${numbers(s).toLowerCase()}`} className={cx("min-h-52 overflow-y-auto rounded-control @max-[960px]/page:max-h-[min(460px,60dvh)]", low ? "max-h-[min(400px,45dvh)]" : "max-h-[min(640px,calc(100dvh-280px))]")}><div ref={set}><Board key={s.id} s={s} src={pictureSrc(r.uuid, team, s.id)} name={name} list={list} at={at} spot={spot} width={width} onPin={onPin} /></div></div>
      {s.step && <p className="text-pretty text-meta text-fg-2">{[s.step.did, s.step.answered].filter(Boolean).map((x) => x.replace(/[.\s]*$/, ".")).join(" ")}</p>}
      {whole.length > 0 && <div data-whole className="flex flex-wrap items-center gap-2"><span className="text-meta text-fg-2">About the whole picture</span>{whole.map((p) => <button key={p.ref} type="button" data-pin-whole data-ref={p.ref} aria-label={`${called(p)}, about the whole picture`} title={p.point.title} aria-current={at?.ref === p.ref || undefined} onClick={() => onPin(p.ref, Math.max(0, placesOfPoint(p.point).findIndex((x) => x.shot === s.id && !x.spot)))} className="relative rounded-full after:absolute after:-inset-1"><span className={cx(pin, at?.ref === p.ref && "!bg-lime !text-lime-ink")}>{p.n}</span></button>)}</div>}
      {large && <Large s={s} src={pictureSrc(r.uuid, team, s.id)} name={name} list={list} at={at} spot={spot} onPin={(ref, k) => { setLarge(false); onPin(ref, k); }} onClose={() => setLarge(false)} />}
    </div>
  );
}
const ZOOMS = [1, 1.5, 2, 3, 4];
/** On a phone a whole desk would be too small to read, so it opens closer: at the first size where the words can be made out. */
const READABLE = 0.45;
/** One picture as large as the window allows, and larger. Pressing a number closes it and opens the point. */
function Large({ s, src, name, list, at, spot, onPin, onClose }: { s: Seen; src: string; name: string; list: readonly NumberedPoint[]; at: At | null; spot: Box | null; onPin: (ref: string, place: number) => void; onClose: () => void }) {
  const { box, set, width: room } = useWidth(), [chosen, setZoom] = useState<number | null>(null), base = s.device === "desktop" ? room || 300 : Math.min(room || 300, Math.max(200, s.width)), first = Math.max(0, ZOOMS.findIndex((z) => (base * z) / s.width >= READABLE || s.device === "picture")), zoom = chosen ?? first, width = Math.round(base * ZOOMS[zoom]!);
  useSpotInView(box, s, at, spot, room ? width : 0);
  return (
    <Sheet open title={name} width="max-w-[min(1400px,calc(100vw-32px))]" onClose={onClose} footer={<><div className="mr-auto flex items-center gap-1.5"><Button size="small" aria-disabled={!zoom || undefined} className={cx(!zoom && "opacity-45")} onClick={() => setZoom(Math.max(0, zoom - 1))}>Zoom out</Button><Button size="small" aria-disabled={zoom === ZOOMS.length - 1 || undefined} className={cx(zoom === ZOOMS.length - 1 && "opacity-45")} onClick={() => setZoom(Math.min(ZOOMS.length - 1, zoom + 1))}>Zoom in</Button><span role="status" className="pl-1 text-meta tabular-nums text-fg-2">{Math.round((width / s.width) * 100)}%</span></div><Button kind="primary" onClick={onClose}>Done</Button></>}>
      <div ref={set} tabIndex={0} role="group" aria-label={name} className="h-[calc(100dvh-190px)] overflow-auto rounded-control bg-surface-2"><div style={{ width: Math.max(width, room), paddingBlock: 1 }}><Board key={s.id} s={s} src={src} name={name} list={list} at={at} spot={spot} width={width} onPin={onPin} /></div></div>
    </Sheet>
  );
}

/** The place of a point close up, for a page too narrow to have the pictures beside the list. Pressing it leads to the picture. */
export function CloseUp({ s, src, spot, n, name, onOpen }: { s: Seen; src: string; spot: Box; n: number; name: string; onOpen: () => void }) {
  const least = Math.min(1, (s.device === "phone" ? 300 : s.device === "desktop" ? 480 : s.width * 0.5) / s.width), w = Math.min(1, Math.max(least, spot.w * 1.5)), h = Math.min(1, Math.max((w * s.width * 0.55) / s.height, Math.min(spot.h * 1.3, (w * s.width) / s.height)));
  const from = (at: number, size: number, of: number) => Math.min(Math.max(0, of > size ? at - size * 0.08 : at + of / 2 - size / 2), 1 - size), x = from(spot.x, w, spot.w), y = from(spot.y, h, spot.h), pct = (v: number) => `${v * 100}%`, clip = Math.min(spot.x + spot.w, x + w) - Math.max(spot.x, x), clipY = Math.min(spot.y + spot.h, y + h) - Math.max(spot.y, y);
  return (
    <button type="button" aria-label={`Point ${n} close up, ${name}. Show the whole picture`} onClick={onOpen} className="relative block w-full max-w-[420px] overflow-hidden rounded-control border border-line-2 bg-surface-2" style={{ aspectRatio: `${s.width * w}/${s.height * h}` }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt="" loading="lazy" className="absolute max-w-none" style={{ width: pct(1 / w), height: pct(1 / h), left: pct(-x / w), top: pct(-y / h) }} />
      <i aria-hidden className="absolute -m-1.25 box-content rounded-tiny border-2 border-white p-0.75 shadow-[0_0_0_1.5px_#161815,inset_0_0_0_1.5px_#161815]" style={{ left: pct((Math.max(spot.x, x) - x) / w), top: pct((Math.max(spot.y, y) - y) / h), width: pct(clip / w), height: pct(clipY / h) }} />
    </button>
  );
}
/** The words that are published with the pictures of a post or an ad, plainly. Those a point is about are marked while it is shown. */
export function PostWords({ r, at }: { r: StoredCouncil; at: At | null }) {
  const { ask } = r, all = postWords(ask), place = ask.kind === "pictures" && ask.post ? POST_PLACES.find((x) => x.id === ask.post!.where)?.title : undefined, box = useRef<HTMLDivElement>(null), p = at && pointAt(r.takes, at.ref)?.point, on = p ? wordsPlace(p, ask) : null;
  useEffect(() => { if (on) box.current?.querySelector("mark, [data-on]")?.scrollIntoView?.({ block: "nearest" }); }, [at?.n, on]);
  if (!all.length) return null;
  const marked = (text: string) => { const i = p?.quote ? text.toLowerCase().indexOf(p.quote.toLowerCase()) : -1; return i < 0 ? text : <>{text.slice(0, i)}<mark className="rounded-tiny bg-lime px-0.5 text-lime-ink">{text.slice(i, i + p!.quote.length)}</mark>{text.slice(i + p!.quote.length)}</>; };
  return <div ref={box} data-words id="words" tabIndex={-1} role="group" aria-label={`The words with it${place ? `, on ${place}` : ""}`} className="flex max-h-[min(300px,34dvh)] @max-[960px]/page:max-h-80 flex-col gap-2.5 overflow-y-auto rounded-control border border-line-2 bg-surface px-4 py-3">
    {all.map((x) => <div key={x.place} data-on={on === x.place || undefined}><h3 className="text-meta text-fg-2">{WORDS_NAMED[x.place]}</h3><p dir="auto" className="whitespace-pre-wrap break-words text-pretty">{on === x.place ? marked(x.text) : x.text}</p></div>)}
  </div>;
}
