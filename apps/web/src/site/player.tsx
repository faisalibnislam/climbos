"use client";
// Plays the six visits of the example report. The pictures and the patience come from a real run of the engine: apps/runner/sample.
import { useEffect, useRef, useState } from "react";
import { cx, IconButton } from "@/ui/kit";
import visits from "./visits.json";

const PACE = 3600;
/* eslint-disable @next/next/no-img-element */
export function Player() {
  const [who, setWho] = useState(0), [at, setAt] = useState(0), [playing, setPlaying] = useState(false), box = useRef<HTMLDivElement>(null), tabs = useRef<HTMLDivElement>(null), touched = useRef(false);
  const visit = visits[who]!, step = visit.steps[at]!, last = at === visit.steps.length - 1;

  // Starts by itself once it is on screen, unless the person prefers less motion or has already used it.
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const seen = new IntersectionObserver(([e]) => { if (!touched.current) setPlaying(e!.isIntersecting); }, { threshold: 0.5 });
    seen.observe(box.current!);
    return () => seen.disconnect();
  }, []);
  useEffect(() => {
    if (!playing) return;
    const t = setTimeout(() => { if (!last) return setAt(at + 1); setWho((who + 1) % visits.length); setAt(0); }, last ? PACE * 1.5 : PACE);
    return () => clearTimeout(t);
  }, [playing, at, who, last]);
  // On a phone the names scroll sideways. Moving only that row keeps the page where it is.
  useEffect(() => { const row = tabs.current!, tab = row.children[who] as HTMLElement; row.scrollTo({ left: tab.offsetLeft - row.offsetLeft - 8, behavior: "smooth" }); }, [who]);
  const use = (next: () => void) => { touched.current = true; setPlaying(false); next(); };
  const mark = step.at;

  return (
    <div ref={box} className="overflow-hidden rounded-panel border border-line-2 bg-surface shadow-lg lg:grid lg:grid-cols-[212px_1fr_320px]">
      <div ref={tabs} role="tablist" aria-label="Visitors" className="flex gap-1 overflow-x-auto border-b border-line-2 bg-surface-2 p-2 lg:flex-col lg:border-b-0 lg:border-r lg:p-3">
        {visits.map((v, n) => (
          <button key={v.name} role="tab" aria-selected={n === who} onClick={() => use(() => { setWho(n); setAt(0); })} className={cx("flex shrink-0 items-center gap-2.5 rounded-control px-3 py-2 text-left", n === who ? "bg-surface shadow-sm" : "hover:bg-hover")}>
            <img src={v.face} alt="" width={36} height={36} className="size-9 shrink-0 rounded-full bg-lime-soft object-cover" />
            <span><span className="block text-ui font-medium">{v.name}</span><span className="block text-meta text-fg-2">{v.age}, {v.job}</span></span>
          </button>
        ))}
      </div>

      <div className="flex h-[400px] items-center justify-center bg-shell p-5 sm:h-[500px] sm:p-8">
        <div className={cx("relative overflow-hidden rounded-card border border-line-2 bg-surface shadow-md", visit.device === "phone" ? "h-full aspect-[390/844]" : "aspect-[1280/800] w-full")}>
          {visit.steps.map((s, n) => <img key={s.picture} src={s.picture} alt={n === at ? `The screen ${visit.name} was looking at` : ""} aria-hidden={n !== at} className={cx("absolute inset-0 size-full object-cover object-top", n === at ? "opacity-100" : "opacity-0")} />)}
          {mark && <span key={`${who}-${at}`} aria-hidden="true" className="tap absolute size-7 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-red shadow-[0_0_0_2px_#fff,inset_0_0_0_2px_#fff]" style={{ left: `${mark[0]}%`, top: `${mark[1]}%` }} />}
        </div>
      </div>

      <div className="flex min-h-[380px] flex-col border-t border-line-2 p-6 lg:border-l lg:border-t-0">
        <p className="text-ui text-fg-2">{visit.situation}</p>
        <div className="my-auto py-6" aria-live={playing ? "off" : "polite"}>
          <p className="font-display text-[25px] leading-[31px] tracking-[-0.01em]">“{step.say}”</p>
          <p className="mt-3 flex flex-wrap items-center gap-x-2 text-ui text-fg-2">{step.did}{step.dead && <span className="font-medium text-red">Nothing happened</span>}{step.stopped && <span className="font-medium text-sage">climbOS stopped it there</span>}</p>
        </div>
        <div className="flex items-center justify-between text-meta text-fg-2"><span>Patience left</span><span className="tabular-nums">{step.patience}%</span></div>
        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-press"><div className={cx("h-full rounded-full transition-[width] duration-500", step.patience < 35 ? "bg-red" : "bg-leaf")} style={{ width: `${step.patience}%` }} /></div>
        <div className="mt-5 flex items-center gap-2">
          <IconButton name="chevron-left" title="Earlier step" disabled={at === 0} onClick={() => use(() => setAt(at - 1))} />
          <IconButton name={playing ? "pause" : "play"} title={playing ? "Pause" : "Play"} onClick={() => { touched.current = true; if (!playing && last) setAt(0); setPlaying(!playing); }} />
          <IconButton name="chevron-right" title="Next step" disabled={last} onClick={() => use(() => setAt(at + 1))} />
          <span className="ml-auto text-meta tabular-nums text-fg-2">Step {at + 1} of {visit.steps.length}</span>
        </div>
      </div>
    </div>
  );
}
