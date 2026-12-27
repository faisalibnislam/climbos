"use client";
// Plays a visitor's steps, or the hardest moments of many, as a short video: each screenshot in turn with the pointer
// gliding to where they acted and what they thought underneath. It all happens in the browser on a canvas, and the same
// canvas can be recorded to a video file, so nothing costs anything on a server.
import { useCallback, useEffect, useRef, useState } from "react";
import { title, viewport, type Step, type Visit } from "@climbos/engine";
import { Button, IconButton, Meter, Notice, Sheet, Slider } from "@/ui/kit";
import { useApp } from "./app";

export type Frame = { uuid: string; visit: Visit; step: Step; /** Who and where, on the first line. */ who: string };
const W = 1280, SHOT = 800, H = 960, MOVE = 650;
const COLORS = { back: "#efefeb", band: "#ffffff", text: "#1d1d1b", soft: "#66665f", pointer: "#ff3b30" };
const FONT = "Inter, system-ui, -apple-system, sans-serif";

/** How long a frame stays, from how much there is to read. */
export const holdFor = (f: Frame) => Math.min(6000, Math.max(2500, 1800 + f.step.act.comment.length * 35));
export const lengthOf = (frames: Frame[], glide = true) => frames.reduce((t, f) => t + (glide ? MOVE : 0) + holdFor(f), 0);
const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Where the screenshot of a frame sits on the canvas: phones are narrower and centred. */
function box(f: Frame) {
  const size = viewport(f.visit.device), scale = Math.min(W / size.width, SHOT / size.height), w = size.width * scale, h = size.height * scale;
  return { x: (W - w) / 2, y: (SHOT - h) / 2, w, h, scale };
}
function pointOf(f: Frame | undefined): [number, number] | null {
  if (!f?.step.point) return null;
  const b = box(f);
  return [b.x + f.step.point[0] * b.scale, b.y + f.step.point[1] * b.scale];
}
function lines(ctx: CanvasRenderingContext2D, text: string, width: number, most: number) {
  const out: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width > width && line) { out.push(line); line = word; } else line = next;
    if (out.length === most) break;
  }
  if (out.length < most && line) out.push(line);
  if (out.length === most && out.join(" ").length < text.length) out[most - 1] = `${out[most - 1]!.replace(/\s*\S*$/, "")}…`;
  return out;
}

/** Draws one moment of the video: frame `n`, `ms` into it. */
function draw(ctx: CanvasRenderingContext2D, frames: Frame[], n: number, ms: number, images: Map<string, HTMLImageElement>, glide: boolean) {
  const f = frames[n]!, b = box(f), img = images.get(`${f.uuid}/${f.step.screenshot}`);
  ctx.fillStyle = COLORS.back; ctx.fillRect(0, 0, W, H);
  if (img?.complete && img.naturalWidth) {
    // A still of a film has a shape of its own, so it is fitted in whole. A screenshot has that of the device.
    const by = f.step.part === undefined ? 0 : Math.min(W / img.naturalWidth, SHOT / img.naturalHeight), w = img.naturalWidth * by, h = img.naturalHeight * by;
    if (by) ctx.drawImage(img, (W - w) / 2, (SHOT - h) / 2, w, h); else ctx.drawImage(img, b.x, b.y, b.w, b.h);
  }
  else { ctx.fillStyle = COLORS.soft; ctx.font = `500 22px ${FONT}`; ctx.textAlign = "center"; ctx.fillText(!f.step.screenshot || img?.dataset.failed ? "No screenshot" : "Loading the screenshot", W / 2, SHOT / 2); ctx.textAlign = "left"; }
  // The pointer glides from where it was on the step before, or from the middle.
  const prev = n > 0 && frames[n - 1]!.visit === f.visit ? pointOf(frames[n - 1]) : null, to = pointOf(f), from = prev ?? (to ? [b.x + b.w / 2, b.y + b.h / 2] as [number, number] : null);
  if (to && from) {
    const t = glide ? ease(Math.min(1, ms / MOVE)) : 1, x = from[0] + (to[0] - from[0]) * t, y = from[1] + (to[1] - from[1]) * t, arrived = !glide || ms >= MOVE;
    if (arrived && f.step.act.action === "click") {
      const r = Math.min(1, (ms - (glide ? MOVE : 0)) / 450);
      ctx.strokeStyle = `rgba(255,59,48,${0.6 * (1 - r)})`; ctx.lineWidth = 4; ctx.beginPath(); ctx.arc(x, y, 14 + r * 30, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.lineWidth = 5; ctx.strokeStyle = "#ffffff"; ctx.beginPath(); ctx.arc(x, y, 15, 0, Math.PI * 2); ctx.stroke();
    ctx.lineWidth = 4; ctx.strokeStyle = COLORS.pointer; ctx.beginPath(); ctx.arc(x, y, 15, 0, Math.PI * 2); ctx.stroke();
  }
  // Underneath: who, which step, how they felt and what they thought.
  ctx.fillStyle = COLORS.band; ctx.fillRect(0, SHOT, W, H - SHOT);
  ctx.fillStyle = COLORS.text; ctx.font = `600 24px ${FONT}`; ctx.fillText(`${f.who} · step ${f.step.index + 1} of ${f.visit.steps.length}`, 40, SHOT + 42);
  ctx.textAlign = "right"; ctx.fillStyle = COLORS.soft; ctx.font = `500 20px ${FONT}`; ctx.fillText(`Felt ${title("mood", f.step.act.mood).toLowerCase()} · simulated visitor`, W - 40, SHOT + 42); ctx.textAlign = "left";
  ctx.fillStyle = COLORS.text; ctx.font = `400 24px ${FONT}`;
  lines(ctx, `“${f.step.act.comment}”`, W - 80, 3).forEach((l, i) => ctx.fillText(l, 40, SHOT + 84 + i * 30));
}

/** The video type this browser records: WebM where it can, MP4 in Safari. */
function recordable(): { type: string; ext: string } | null {
  if (typeof MediaRecorder === "undefined" || typeof HTMLCanvasElement === "undefined" || !("captureStream" in HTMLCanvasElement.prototype)) return null;
  for (const [type, ext] of [["video/webm;codecs=vp9", "webm"], ["video/webm", "webm"], ["video/mp4", "mp4"]] as const) if (MediaRecorder.isTypeSupported(type)) return { type, ext };
  return null;
}

/** The player. With `autoPlay` it starts by itself, unless the person has asked for less motion. */
/** What the screen reader read out to them at this moment. They never saw the screenshot above it. */
export function Heard({ step }: { step: Step | undefined }) {
  if (!step?.heard) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-ui font-medium">What the screen reader read</p>
      <p className="text-meta text-fg-2">They didn’t see this screen.</p>
      <div tabIndex={0} role="group" aria-label="What the screen reader read" className="max-h-60 overflow-y-auto whitespace-pre-wrap break-words rounded-control bg-surface-2 p-2.5 font-mono text-meta">{step.heard}</div>
    </div>
  );
}

export function Player({ frames, autoPlay, name, onFrame }: { frames: Frame[]; autoPlay?: boolean; /** The downloaded file's name, without the ending. */ name: string; onFrame?: (n: number) => void }) {
  const { team } = useApp(), canvas = useRef<HTMLCanvasElement>(null), images = useRef(new Map<string, HTMLImageElement>()), [n, setN] = useState(0), [playing, setPlaying] = useState(false);
  const clock = useRef({ start: 0, n: 0 }), [recording, setRecording] = useState(false), [error, setError] = useState(""), recorder = useRef<MediaRecorder | null>(null), [glide, setGlide] = useState(true), format = useRef<ReturnType<typeof recordable>>(null), [canRecord, setCanRecord] = useState(false);
  useEffect(() => { const r = reduced(); setGlide(!r); format.current = recordable(); setCanRecord(format.current !== null); if (autoPlay && !r && frames.length) { clock.current = { start: performance.now(), n: 0 }; setPlaying(true); } }, [autoPlay, frames.length]);
  // Every screenshot is fetched once, from this site, so the canvas can still be recorded.
  useEffect(() => {
    for (const f of frames) {
      const key = `${f.uuid}/${f.step.screenshot}`;
      if (!f.step.screenshot || images.current.has(key)) continue;
      const img = new Image();
      img.onerror = () => { img.dataset.failed = "1"; img.onload?.(new Event("load")); };
      img.onload = () => { if (canvas.current) { const ctx = canvas.current.getContext("2d"); if (ctx) draw(ctx, frames, clock.current.n, MOVE * 2, images.current, false); } };
      img.src = `/api/images/${f.uuid}/${f.step.screenshot}?team=${team}`;
      images.current.set(key, img);
    }
  }, [frames, team]);
  const show = useCallback((to: number) => { const k = Math.max(0, Math.min(frames.length - 1, to)); clock.current = { start: performance.now(), n: k }; setN(k); onFrame?.(k); }, [frames.length, onFrame]);
  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx || !frames.length) return;
    if (!playing) { draw(ctx, frames, Math.min(n, frames.length - 1), MOVE * 2, images.current, false); return; }
    let raf = 0;
    const tick = (now: number) => {
      const { start, n: at } = clock.current, f = frames[at]!, ms = now - start, moving = glide || recording, total = (moving ? MOVE : 0) + holdFor(f);
      if (ms >= total) {
        if (at + 1 >= frames.length) { draw(ctx, frames, at, total, images.current, moving); setPlaying(false); recorder.current?.stop(); return; }
        clock.current = { start: now, n: at + 1 }; setN(at + 1); onFrame?.(at + 1);
      }
      draw(ctx, frames, clock.current.n, now - clock.current.start, images.current, moving);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, frames, glide, recording, n, onFrame]);
  // Leaving the page ends the recording and throws it away: half a video nobody asked for shouldn’t download.
  useEffect(() => () => { const r = recorder.current; if (r) { r.ondataavailable = r.onstop = null; r.stop(); } }, []);

  const play = () => { if (n >= frames.length - 1 && !playing) show(0); else clock.current = { start: performance.now(), n }; setPlaying(!playing); };
  const record = () => {
    const f = format.current, c = canvas.current;
    if (!f || !c) return;
    setError("");
    try {
      const chunks: Blob[] = [], r = new MediaRecorder((c as HTMLCanvasElement & { captureStream(fps: number): MediaStream }).captureStream(30), { mimeType: f.type });
      r.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      r.onstop = () => {
        recorder.current = null; setRecording(false);
        if (!chunks.length) return;
        const url = URL.createObjectURL(new Blob(chunks, { type: f.type })), a = document.createElement("a");
        a.href = url; a.download = `${name}.${f.ext}`; a.click();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
      };
      recorder.current = r; r.start(500); setRecording(true); show(0); setPlaying(true);
    } catch { setError("This browser couldn’t record the video. Try Chrome, Edge or Firefox."); }
  };
  const stop = () => { setPlaying(false); recorder.current?.stop(); };
  if (!frames.length) return null;
  const seconds = Math.round(lengthOf(frames, glide) / 1000);
  return (
    <div className="mx-auto flex w-full max-w-[760px] flex-col gap-3">
      <canvas ref={canvas} width={W} height={H} role="img" aria-label={`Replay, step ${n + 1} of ${frames.length}: ${frames[n]?.step.act.comment ?? ""}`} className="w-full rounded-control border border-line-2 bg-surface-2" />
      {recording ? (
        <div className="flex items-center gap-3"><div className="flex min-w-0 flex-1 flex-col gap-1.5"><Meter value={n + 1} total={frames.length} label="Recording" /><p className="text-meta text-fg-2">Recording the video: {n + 1} of {frames.length}. It plays through once, about {seconds} seconds.</p></div><Button onClick={stop}>Stop</Button></div>
      ) : (
        <div className="flex items-center gap-2.5">
          <IconButton name={playing ? "pause" : "play"} title={playing ? "Pause" : "Play"} onClick={play} />
          <Slider label="Moment" value={n} max={Math.max(0, frames.length - 1)} disabled={frames.length < 2} valueText={`${n + 1} of ${frames.length}`} onChange={(k) => { setPlaying(false); show(k); }} className="flex-1" />
          <span className="min-w-14 text-right tabular-nums text-fg-2">{n + 1} of {frames.length}</span>
          {canRecord && <Button icon="arrow-up-from-bracket" onClick={record}>Download video</Button>}
        </div>
      )}
      <Heard step={frames[n]?.step} />
      {!glide && !recording && <p className="text-meta text-fg-2">Your device asks for less motion, so the pointer jumps instead of gliding and nothing plays until you press play.</p>}
      {error && <Notice text={error} />}
    </div>
  );
}

/** A button by a visitor's replay that opens their visit as a video. */
export function SessionVideo({ uuid, visit, who }: { uuid: string; visit: Visit; who: string }) {
  const [open, setOpen] = useState(false), frames = visit.steps.map((step) => ({ uuid, visit, step, who }));
  if (visit.steps.length < 2) return null;
  return <>
    <Button size="small" icon="play" onClick={() => setOpen(true)}>Play as video</Button>
    {open && <Sheet open title={`${visit.persona.name}’s visit`} width="max-w-[880px]" onClose={() => setOpen(false)} footer={<Button kind="primary" onClick={() => setOpen(false)}>Done</Button>}>
      <Player frames={frames} autoPlay name={`${visit.persona.name} visit`} />
    </Sheet>}
  </>;
}
