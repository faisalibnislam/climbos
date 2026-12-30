"use client";
// The logo, drawn from its own paths, and the climb it can make. Without scripts, before it plays and after it has played, it is simply the logo:
// every move ends where the artwork already is, and leaves nothing behind.
import { useCallback, useEffect, useId, useImperativeHandle, useRef, type Ref } from "react";
import { GREENS, LETTERS, LOGO, MARK, WORD, type Mark } from "./art";
import { EASE, lengthOf, SCORE, type Kind } from "./score";

/** Where the steps are cut, from the lowest to the highest: the height of each and how far from the left it starts, just before the corner that leads up to it. */
type Cuts = readonly (readonly [top: number, left: number])[];
const CUTS: Record<Kind, { lime: Cuts; leaf: Cuts; /** How far a tread slides down its own slope. */ slide: number }> = {
  signature: { lime: [[271.268, 0], [138.412, 105.413], [5.55664, 238.269]], leaf: [[412.871, 0], [275.811, 235.833], [138.75, 372.894]], slide: 40 },
  short: { lime: [[537.254, 0], [268.627, 213.139], [0, 481.766]], leaf: [[823.567, 0], [546.438, 476.842], [269.309, 753.971]], slide: 80 },
};
export type Player = { /** From the start, or on from where it was paused. */ play: () => void; pause: () => void; replay: () => void; /** Holds the logo at this moment, in milliseconds. */ seek: (ms: number) => void };

/** One flight of steps. Each step stands inside the one before it, so it hides behind it until it rises. */
function Steps({ name, d, fill, cuts, floor, right, treads, n = 0, id }: { name: "lime" | "leaf"; d: string; fill: string; cuts: Cuts; floor: number; right: number; treads?: Mark["treads"]; n?: number; id: string }) {
  const [top, left] = cuts[n]!, clip = `${id}-${name}-${n}`;
  return (
    <g data-part={`${name}-${n}`} data-from={n ? cuts[n - 1]![0] - top : floor - top}>
      <clipPath id={clip}><rect x={left} y={top} width={right - left} height={floor * 1.6} /></clipPath>
      {/* At rest the lowest step is the whole flight, uncut, just as in the file. The cuts and the other steps are there only while it moves. */}
      <path d={d} fill={fill} data-cut={clip} display={n ? "none" : undefined} />
      {n < cuts.length - 1 && <Steps {...{ name, d, fill, cuts, floor, right, treads, id }} n={n + 1} />}
      {treads && <path data-part={`tread-${n}`} d={treads[n]} fill={GREENS.leaf} />}
    </g>
  );
}

/**
 * The logo with its animation: `signature` is the whole logo, `short` the mark alone.
 * It never starts by itself. Whoever shows it calls `play` through `player`.
 */
export function LogoReveal({ kind, tone = "light", className, player, onTime, onState }: { kind: Kind; /** The ground it stands on. */ tone?: "light" | "dark"; className?: string; player?: Ref<Player>; onTime?: (ms: number) => void; onState?: (playing: boolean) => void }) {
  const svg = useRef<SVGSVGElement>(null), id = useId().replace(/[^\w-]/g, ""), running = useRef<Animation[]>([]), frame = useRef(0), told = useRef({ onTime, onState });
  useEffect(() => { told.current = { onTime, onState }; });
  const art = kind === "short" ? MARK : LOGO, { lime, leaf, slide } = CUTS[kind], total = lengthOf(kind);

  const cut = useCallback((on: boolean) => svg.current?.querySelectorAll<SVGPathElement>("[data-cut]").forEach((el, n) => {
    if (on) el.setAttribute("clip-path", `url(#${el.dataset.cut})`); else el.removeAttribute("clip-path");
    if (n % 3) el.setAttribute("display", on ? "inline" : "none");
  }), []);
  const clear = useCallback(() => { cancelAnimationFrame(frame.current); running.current.forEach((a) => a.cancel()); running.current = []; cut(false); }, [cut]);
  useEffect(() => clear, [clear]);
  /** Every move lasts as long as the whole animation, waiting before and after its turn, so all of them share one clock. */
  const set = useCallback((ms: number) => {
    cut(true);
    if (!running.current.length) running.current = SCORE[kind].moves.map((m) => {
      const el = svg.current!.querySelector<SVGElement>(`[data-part="${m.part}"]`)!, what = m.part.split("-")[0], here = "translate(0px, 0px)";
      const frames: Keyframe[] = what === "tile" ? [{ opacity: 0 }, { opacity: 1 }] : what === "tread" ? [{ opacity: 0, transform: `translate(${-slide}px, ${-slide * 0.944}px)` }, { opacity: 1, transform: here }] : [{ transform: `translate(0px, ${what === "letter" ? art.h : el.dataset.from}px)` }, { transform: here }];
      return el.animate(frames, { delay: m.at, duration: m.for, endDelay: total - m.at - m.for, easing: EASE, fill: "both" });
    });
    running.current.forEach((a) => { a.pause(); a.currentTime = ms; });
  }, [art.h, cut, kind, slide, total]);

  useImperativeHandle(player, () => {
    const say = (ms: number, playing: boolean) => { told.current.onTime?.(ms); told.current.onState?.(playing); };
    const watch = () => {
      const one = running.current[0], now = Number(one?.currentTime ?? total);
      // A browser may stop its clock a hair before the end.
      if (one?.playState === "finished" || now >= total - 0.5) { clear(); return say(total, false); }
      told.current.onTime?.(now); frame.current = requestAnimationFrame(watch);
    };
    const go = () => { cancelAnimationFrame(frame.current); running.current.forEach((a) => a.play()); told.current.onState?.(true); frame.current = requestAnimationFrame(watch); };
    return {
      play: () => { if (!running.current.length) set(0); go(); },
      pause: () => { cancelAnimationFrame(frame.current); const now = Number(running.current[0]?.currentTime ?? total); if (running.current.length) set(now); say(now, false); },
      replay: () => { set(0); go(); },
      seek: (ms) => { cancelAnimationFrame(frame.current); if (ms >= total) clear(); else set(ms); say(ms, false); },
    };
  }, [clear, set, total]);

  return (
    <svg ref={svg} viewBox={`0 0 ${art.w} ${art.h}`} width={art.w} height={art.h} role="img" aria-label="climbOS" className={className} style={{ overflow: "hidden" }}>
      <clipPath id={`${id}-tile`}><rect y={art.y} width={art.size} height={art.size} rx={art.r} /></clipPath>
      <g clipPath={`url(#${id}-tile)`}>
        <rect data-part="tile" y={art.y} width={art.size} height={art.size} rx={art.r} fill={GREENS.tile} />
        <Steps id={id} name="lime" d={art.lime} fill={GREENS.lime} cuts={lime} floor={art.h} right={art.size} treads={art.treads} />
        <Steps id={id} name="leaf" d={art.leaf} fill={GREENS.leaf} cuts={leaf} floor={art.h} right={art.size} />
      </g>
      {kind === "signature" && LETTERS.map((d, n) => <path key={n} data-part={`letter-${n}`} d={d} fill={WORD[tone]} fillRule="evenodd" clipRule="evenodd" />)}
    </svg>
  );
}
