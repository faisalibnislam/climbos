"use client";
/* eslint-disable @next/next/no-img-element */
// The picture at the top: a hillside whose steps are the shop's pages, with the six visitors of the example report standing where each of them gave up.
import { useEffect, useRef, useState } from "react";
import { Icon, IconButton } from "@/ui/kit";
import { cx, job } from "../look";
import { Patience, who } from "../mock/people";
import { CLIMB, SIGNS, STOPS, type Spot } from "./climb";

const near = (v: number) => Math.round(v * 100) / 100;
/** The way up along the front of the steps, as far as the last one. */
function trail(steps: readonly Spot[], r: number) {
  let d = `M0 ${steps[0]![1] - 16}`;
  for (let n = 1; n < steps.length - 1; n++) { const [x, y] = steps[n]!, before = steps[n - 1]![1] - 16, now = y - 16; d += `H${x - r - 14}Q${x - 14} ${before} ${x - 14} ${before - r}V${now + r}Q${x - 14} ${now} ${x + r - 14} ${now}`; }
  const [a, y] = steps.at(-2)!, b = steps.at(-1)![0]; return `${d}H${a + (b - a) * 0.72}`;
}
function Hillside({ shape, picture, on, setOn, className }: { shape: (typeof CLIMB)["wide"]; picture: string; on: number; setOn: (n: number) => void; className?: string }) {
  const { w, h, steps } = shape, tall = h > w, now = STOPS[on]!, spot = (step: number, at: number) => { const [x, y] = steps[step]!, next = Math.min(steps[step + 1]![0], w); return { x: near(((x + (next - x) * at) / w) * 100), y: near((y / h) * 100) }; };
  const person = who(now.who), here = spot(now.step, now.at);
  const card = <figure key={on} className="speak lifted p-4 text-left sm:p-5"><blockquote className="font-display text-[20px] leading-6 tracking-[-0.015em] sm:text-[23px] sm:leading-7">“{now.say}”</blockquote><figcaption className="mt-2.5 text-ui leading-[19px]"><span className="block font-medium">{person.name}, {person.age}, {job(person.job)}</span><span className={cx("block", now.step === 4 ? "text-sage" : "text-red")}>{now.end}</span></figcaption></figure>;
  return (
    <div className={cx("relative overflow-hidden", className)} style={{ aspectRatio: `${w}/${h}` }}>
      {/* Only the shape on screen is fetched. */}
      <picture><source media={tall ? "(min-width: 768px)" : "(max-width: 767px)"} srcSet="data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==" /><img src={`/site/hills/${picture}.webp`} alt="" width={w} height={h} fetchPriority="high" className="absolute inset-0 size-full [mask-image:linear-gradient(transparent,#000_16%)]" /></picture>
      <svg viewBox={`0 0 ${w} ${h}`} aria-hidden="true" className="absolute inset-0 size-full"><path d={trail(steps, tall ? 34 : 46)} fill="none" stroke="#fff" strokeWidth={tall ? 6 : 5} className="trail" /></svg>
      {SIGNS.map((s, n) => { const p = spot(n + 1, 0); return <span key={s} className="absolute text-[12px] font-medium leading-4 text-[#1e2719] sm:text-[15px] sm:leading-5" style={{ left: `calc(${p.x}% + ${tall ? 12 : 34}px)`, top: `calc(${p.y}% + ${tall ? 7 : 12}px)`, maxWidth: tall ? 84 : undefined }}>{s}</span>; })}
      {STOPS.map((s, n) => { const p = spot(s.step, s.at), v = who(s.who), left = v.steps.at(-1)!.patience; return (
        <button key={s.who} type="button" aria-pressed={n === on} aria-label={`${s.who}: ${s.end}`} onClick={() => setOn(n)} className="stand absolute -translate-x-1/2 -translate-y-full rounded-full!" style={{ left: `${p.x}%`, top: `${p.y}%` }}>
          <Patience face={v.face} left={left} size={tall ? 42 : 62} className={cx("shadow-md transition-[scale] duration-300", n === on ? "scale-115" : "opacity-95 hover:scale-108")} /><span aria-hidden="true" className="mx-auto -mt-0.5 block h-2 w-0.5 bg-white sm:h-3" />
        </button>); })}
      {tall ? <div aria-live="polite" className="absolute left-5 top-2 w-[70%]">{card}</div> : <div aria-live="polite" className="absolute w-[330px] pb-[104px]" style={{ bottom: `${near(100 - here.y)}%`, left: `clamp(24px, calc(${here.x}% - ${now.step > 2 ? 250 : 80}px), calc(100% - 354px))` }}>{card}</div>}
    </div>
  );
}
export function Hero() {
  const [on, setOn] = useState(3), [playing, setPlaying] = useState(false), box = useRef<HTMLDivElement>(null), touched = useRef(false);
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const o = new IntersectionObserver(([e]) => { if (!touched.current) setPlaying(e!.isIntersecting); }, { threshold: 0.3 });
    o.observe(box.current!); return () => o.disconnect();
  }, []);
  useEffect(() => { if (!playing) return; const t = setTimeout(() => setOn((on + 1) % STOPS.length), 5200); return () => clearTimeout(t); }, [playing, on]);
  const pick = (n: number) => { touched.current = true; setPlaying(false); setOn(n); };
  return (
    <div ref={box} className="relative">
      <Hillside shape={CLIMB.wide} picture="climb" on={on} setOn={pick} className="max-md:hidden" />
      <Hillside shape={CLIMB.tall} picture="climb-tall" on={on} setOn={pick} className="md:hidden" />
      <div className="absolute bottom-4 right-4 flex items-center gap-3 text-right text-ui text-white sm:bottom-6 sm:right-8"><span className="max-w-[15rem] sm:max-w-none">Six visitors to a tea shop we made up, each where they stopped</span><IconButton name={playing ? "pause" : "play"} title={playing ? "Pause" : "Play"} onClick={() => { touched.current = true; setPlaying(!playing); }} /></div>
    </div>
  );
}
export const Arrow = () => <Icon name="arrow-right" size={13} className="transition-transform group-hover:translate-x-1" />;
