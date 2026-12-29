"use client";
/* eslint-disable @next/next/no-img-element */
// The picture at the top: a hillside whose steps are the shop's pages. The six visitors of the example report walk up it, and each stops where they gave up.
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { IconButton } from "@/ui/kit";
import { cx, job } from "../look";
import { Patience, who } from "../mock/people";
import { CLIMB, SIGNS, STOPS, type Spot } from "./climb";

type Shape = (typeof CLIMB)["wide"];
const near = (v: number) => Math.round(v * 100) / 100, NOTHING = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
/** How far the sky and each hill lag behind the page while it scrolls, and how far they lean with the pointer, in pixels. The hill people stand on stays put. */
const DEPTH = [[130, 16], [84, 11], [42, 6]] as const;
const place = ({ w, steps }: Shape, step: number, at: number): Spot => { const [x, y] = steps[step]!, next = Math.min(steps[step + 1]![0], w); return [x + (next - x) * at, y]; };
/** The way up along the front of the steps, as far as the last one. */
function trail(steps: readonly Spot[], most: number) {
  let d = `M0 ${steps[0]![1] - 16}`;
  for (let n = 1; n < steps.length - 1; n++) { const [x, y] = steps[n]!, before = steps[n - 1]![1] - 16, now = y - 16, r = Math.min(most, (before - now) / 2); d += `H${x - r - 14}Q${x - 14} ${before} ${x - 14} ${before - r}V${now + r}Q${x - 14} ${now} ${x + r - 14} ${now}`; }
  const [a, y] = steps.at(-2)!, b = steps.at(-1)![0]; return `${d}H${a + (b - a) * 0.72}`;
}
/** A visitor's walk from the left edge to their stop, hopping up each step, as offsets from where they end up. */
function walk(shape: Shape, step: number, at: number): { frames: Keyframe[]; time: number } {
  const { w, steps } = shape, [ex, ey] = place(shape, step, at), e = w * 0.022, cq = (v: number) => near((v / w) * 100), t = (x: number, y: number) => `translate(${cq(x - ex)}cqw, ${cq(y - ey)}cqw)`;
  const way: { x: number; y: number; cost: number; easing: string }[] = [{ x: -w * 0.05, y: steps[0]![1], cost: 0, easing: "linear" }]; let from = -w * 0.05;
  for (let k = 1; k <= step; k++) {
    const [x, y] = steps[k]!, low = steps[k - 1]![1];
    way.push({ x: x - e, y: low, cost: x - e - from, easing: "cubic-bezier(0.33, 1, 0.68, 1)" }, { x: x + e * 0.4, y: y - w * 0.02, cost: w * 0.06, easing: "cubic-bezier(0.32, 0, 0.67, 0)" }, { x: x + e * 1.6, y, cost: w * 0.035, easing: "linear" }); from = x + e * 1.6;
  }
  way.push({ x: ex, y: ey, cost: Math.max(ex - from, 0), easing: "linear" });
  const all = way.reduce((n, p) => n + p.cost, 0); let sum = 0;
  return { time: (all / w) * 4300, frames: way.map((p) => { sum += p.cost; return { transform: t(p.x, p.y), offset: Math.min(1, sum / all), easing: p.easing }; }) };
}

function Hillside({ shape, picture, on, setOn, walking, round, done, className }: { shape: Shape; picture: string; on: number; setOn: (n: number) => void; walking: boolean; /** Goes up each time they should climb again. */ round: number; done: () => void; className?: string }) {
  const { w, h, steps } = shape, tall = shape === CLIMB.tall, box = useRef<HTMLDivElement>(null), pins = useRef<(HTMLButtonElement | null)[]>([]), hills = useRef<(HTMLImageElement | null)[]>([]);
  const spot = (step: number, at: number) => { const [x, y] = place(shape, step, at); return { x: near((x / w) * 100), y: near((y / h) * 100) }; };

  useEffect(() => {
    if (!round || !box.current?.offsetWidth) return;
    // Whoever goes furthest starts first, so nobody has to pass anyone.
    const order = STOPS.map((s, n) => ({ ...s, n })).sort((a, b) => b.step + b.at - a.step - a.at), going = order.flatMap(({ step, at, n, who: name }, k) => {
      const pin = pins.current[n]!, { frames, time } = walk(shape, step, at), o = { duration: time, delay: k * 380, fill: "backwards" as const };
      return [pin.animate(frames, o), pin.querySelector(".patience")!.animate([{ "--left": 100 }, { "--left": who(name).steps.at(-1)!.patience }] as unknown as Keyframe[], { ...o, easing: "ease-in" })];
    });
    let live = true; void Promise.all(going.map((a) => a.finished)).then(() => { if (live) done(); }, () => {});
    return () => { live = false; going.forEach((a) => a.cancel()); };
  }, [round, shape, done]);
  // The hills lean a little towards the pointer, each by its own distance.
  useEffect(() => {
    if (!matchMedia("(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)").matches) return;
    let x = 0, to = 0, frame = 0;
    const step = () => { x += (to - x) * 0.07; hills.current.forEach((el, n) => { if (el) el.style.translate = `${(-x * DEPTH[n]![1]).toFixed(2)}px 0`; }); frame = Math.abs(to - x) > 0.002 ? requestAnimationFrame(step) : 0; };
    const move = (e: PointerEvent) => { if (scrollY > innerHeight) return; to = (e.clientX / innerWidth) * 2 - 1; frame ||= requestAnimationFrame(step); };
    addEventListener("pointermove", move, { passive: true });
    return () => { removeEventListener("pointermove", move); cancelAnimationFrame(frame); };
  }, []);

  return (
    <div ref={box} className={cx("hillside relative overflow-hidden", className)} style={{ aspectRatio: `${w}/${h}` }}>
      {[0, 1, 2, 3].map((n) => (
        // Only the shape on screen is fetched.
        <picture key={n}><source media={tall ? "(min-width: 768px)" : "(max-width: 767px)"} srcSet={NOTHING} /><img ref={(e) => { if (n < 3) hills.current[n] = e; }} src={`/site/hills/${picture}-${n}.webp`} alt="" width={w} height={h} fetchPriority="high" className={cx("absolute inset-0 size-full", n < 3 && "sink scale-x-[1.03]", !n && "[mask-image:linear-gradient(transparent,#000_16%)]")} style={n < 3 ? ({ "--d": `${near(DEPTH[n]![0] * (tall ? 0.6 : 1))}px` } as CSSProperties) : undefined} /></picture>
      ))}
      {/* The fourth hill stands in front of the one they climb, and is drawn with it. */}
      <picture><source media={tall ? "(min-width: 768px)" : "(max-width: 767px)"} srcSet={NOTHING} /><img src={`/site/hills/${picture}-4.webp`} alt="" width={w} height={h} className="absolute inset-0 size-full" /></picture>
      <svg viewBox={`0 0 ${w} ${h}`} aria-hidden="true" className="absolute inset-0 size-full"><path d={trail(steps, tall ? 28 : 46)} fill="none" stroke="#fff" strokeWidth={tall ? 6 : 5} className="trail" /></svg>
      {SIGNS.map((s, n) => { const p = spot(n + 1, 0); return <span key={s} className="absolute whitespace-nowrap rounded-chip bg-white px-1.5 py-0.5 text-[11px] font-medium leading-4 text-[#1e2719] shadow-sm md:px-2 md:text-[13px] md:leading-5" style={{ left: `calc(${p.x}% + ${tall ? 9 : 26}px)`, top: `calc(${p.y}% + ${tall ? 9 : 13}px)` }}>{s}</span>; })}
      {STOPS.map((s, n) => { const p = spot(s.step, s.at), v = who(s.who); return (
        <button key={s.who} ref={(e) => { pins.current[n] = e; }} type="button" aria-pressed={n === on} aria-label={`${s.who}: ${s.end}`} onClick={() => setOn(n)} className="absolute -translate-x-1/2 -translate-y-full" style={{ left: `${p.x}%`, top: `${p.y}%` }}>
          <Patience face={v.face} left={v.steps.at(-1)!.patience} size={tall ? 38 : 62} className={cx("shadow-md transition-[scale] duration-300", n === on && !walking ? "scale-115" : "[@media(hover:hover)]:hover:scale-108")} /><span aria-hidden="true" className="mx-auto -mt-0.5 block h-2 w-0.5 bg-white sm:h-3" />
        </button>); })}
    </div>
  );
}
/** `children` is the headline. On a wide screen it stands in the sky beside the hillside, on a small one above it. */
export function Hero({ children }: { children: ReactNode }) {
  const [on, setOn] = useState(3), [playing, setPlaying] = useState(false), [walking, setWalking] = useState(false), [round, setRound] = useState(0), box = useRef<HTMLDivElement>(null), touched = useRef(false), climbed = useRef(false);
  const climb = () => { if (matchMedia("(prefers-reduced-motion: reduce)").matches) return; setWalking(true); setRound((n) => n + 1); }, done = useCallback(() => { setOn(3); setWalking(false); }, []);
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const o = new IntersectionObserver(([e]) => { if (e!.isIntersecting && !climbed.current) { climbed.current = true; climb(); } if (!touched.current) setPlaying(e!.isIntersecting); }, { threshold: 0.3 });
    o.observe(box.current!); return () => o.disconnect();
  }, []);
  useEffect(() => { if (!playing || walking) return; const t = setTimeout(() => setOn((on + 1) % STOPS.length), 5200); return () => clearTimeout(t); }, [playing, on, walking]);
  const pick = (n: number) => { touched.current = true; setPlaying(false); setWalking(false); setOn(n); }, same = { on, setOn: pick, walking, round, done };
  const now = STOPS[on]!, person = who(now.who);
  return (
    <div ref={box} className="relative flow-root">
      <div className="relative z-10 min-[1100px]:absolute min-[1100px]:inset-x-0 min-[1100px]:top-0">{children}</div>
      <Hillside shape={CLIMB.wide} picture="climb" {...same} className="max-md:hidden md:max-[1099px]:mt-[calc(max(0px,(930px-100vw)*0.5)-190px)] min-[1720px]:-mt-16" />
      <Hillside shape={CLIMB.tall} picture="climb-tall" {...same} className="md:hidden" />
      {/* What they say has a place of its own on the dark hill, so it never covers anyone or anything. */}
      <div className="absolute inset-x-4 bottom-3 z-10 md:left-auto md:right-8 md:w-[min(430px,calc(60vw-180px))] min-[1100px]:bottom-6 min-[1100px]:w-[380px] min-[1280px]:right-[max(2rem,calc(50%-40rem))] min-[1280px]:w-[400px]">
        <div className="lifted flex items-start gap-3 p-3 text-left min-[1280px]:p-5">
          {walking ? <p className="min-w-0 flex-1 font-display text-[16px] leading-5 min-[1280px]:min-h-[106px] min-[1280px]:text-[21px] min-[1280px]:leading-[26px]">Six people went looking for tea. Watch how far each of them gets.</p> : <figure key={on} aria-live="polite" className="speak min-w-0 flex-1 min-[1280px]:min-h-[106px]"><blockquote className="font-display text-[16px] leading-5 md:max-[899px]:text-[14px] md:max-[899px]:leading-[17px] tracking-[-0.01em] min-[1280px]:text-[21px] min-[1280px]:leading-[26px]">“{now.say}”</blockquote><figcaption className="mt-1.5 text-[12px] leading-4 min-[1280px]:mt-2 min-[1280px]:text-ui min-[1280px]:leading-[19px]"><span className="font-medium">{person.name}<span className="max-[1279px]:hidden">, {person.age}, {job(person.job)}</span></span><span className={cx("max-[1279px]:before:content-[':_'] min-[1280px]:block", now.step === 4 ? "text-sage" : "text-red")}>{now.end}</span></figcaption></figure>}
          <span className="flex shrink-0 gap-1.5 max-[899px]:flex-col"><IconButton name="rotate-left" title="Watch them climb again" className="motion-reduce:hidden max-[899px]:h-7! max-[899px]:w-7!" onClick={climb} /><IconButton name={playing ? "pause" : "play"} title={playing ? "Pause what they say" : "Play what they say"} className="max-[899px]:h-7! max-[899px]:w-7!" onClick={() => { touched.current = true; setPlaying(!playing); }} /></span>
        </div>
        <p className="mt-2.5 text-right text-ui text-white max-[1099px]:hidden">Six visitors to a tea shop we made up, each where they stopped</p>
      </div>
    </div>
  );
}
