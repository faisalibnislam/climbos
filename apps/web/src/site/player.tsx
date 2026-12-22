"use client";
// Plays the six visits of the example report on the coded shop. The clicks and the patience come from a real run of the engine: apps/runner/sample.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { cx, IconButton } from "@/ui/kit";
import { Patience, Pointer } from "./mock/people";
import { Device, Shop, type ShopPage, type Spot } from "./mock/shop";
import visits from "./visits.json";

type Step = { say: string; did: string; patience: number; dead: boolean; stopped: string | null; page: ShopPage; spot: Spot; typed?: string };
const PACE = 3800, useBrowserLayout = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** The shop with one visitor's pointer on what they were looking at, scrolled so it can be seen. */
function Stage({ visit, step, id }: { visit: (typeof visits)[number]; step: Step; id: string }) {
  const view = useRef<HTMLDivElement>(null), sheet = useRef<HTMLDivElement>(null), [place, setPlace] = useState<{ x: number; y: number; up: number; flip: boolean } | null>(null), phone = visit.device === "phone";
  useBrowserLayout(() => {
    const measure = () => {
      const v = view.current!, s = sheet.current!, t = s.querySelector(`[data-t="${step.spot}"]`);
      if (!t) return;
      const root = s.getBoundingClientRect(), b = t.getBoundingClientRect(), y = b.top - root.top + b.height * 0.6, x = b.left - root.left + Math.min(b.width * 0.5, 150);
      setPlace({ x, y, up: Math.max(0, Math.min(y - v.clientHeight * 0.5, s.scrollHeight - v.clientHeight)), flip: x > v.clientWidth * 0.62 });
    };
    measure();
    const o = new ResizeObserver(measure);
    o.observe(view.current!);
    return () => o.disconnect();
  }, [step, phone]);
  return (
    <Device phone={phone} className={phone ? "h-full aspect-[390/800]" : "w-full"} label={`The screen ${visit.name} was looking at`}>
      <div ref={view} className={cx("relative overflow-hidden", phone ? "h-full" : "aspect-[1280/790]")}>
        <div ref={sheet} className="sheet" style={{ transform: `translateY(${-(place?.up ?? 0)}px)` }}><div key={step.page} className="page-in"><Shop page={step.page} typed={step.typed} /></div>
          {place && <span className="cursor" style={{ transform: `translate(${place.x}px, ${place.y}px)` }}>{step.did.startsWith("Clicked") && <span key={id} className={cx("press", step.dead ? "text-red" : "text-[#6fa02f]")} />}<Pointer face={visit.face} left={step.patience} flip={place.flip} /></span>}
        </div>
      </div>
    </Device>
  );
}

export function Player() {
  const [who, setWho] = useState(0), [at, setAt] = useState(0), [playing, setPlaying] = useState(false), box = useRef<HTMLDivElement>(null), tabs = useRef<HTMLDivElement>(null), touched = useRef(false);
  const visit = visits[who]!, step = visit.steps[at] as Step, last = at === visit.steps.length - 1;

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

  return (
    <div ref={box} className="theme-light text-fg">
      <div ref={tabs} role="tablist" aria-label="Visitors" className="-mx-5 flex gap-2 overflow-x-auto px-5 pb-4 pt-1 sm:mx-0 sm:px-0 lg:grid lg:grid-cols-6">
        {visits.map((v, n) => (
          <button key={v.name} role="tab" aria-selected={n === who} onClick={() => use(() => { setWho(n); setAt(0); })} className={cx("flex shrink-0 items-center gap-2.5 rounded-card border p-2.5 text-left", n === who ? "border-transparent bg-lime text-lime-ink" : "border-line-2 bg-surface text-fg hover:bg-lime-soft")}>
            <Patience face={v.face} left={n === who ? step.patience : v.steps.at(-1)!.patience} size={42} />
            <span className="min-w-0"><span className="block truncate text-ui font-medium">{v.name}</span><span className="block text-meta opacity-75">{v.device === "phone" ? "On a phone" : "On a laptop"}</span></span>
          </button>
        ))}
      </div>
      <div className="overflow-hidden border border-ink/60 bg-surface lg:grid lg:grid-cols-[1fr_350px]">
        <div className="relative flex h-[470px] items-center justify-center overflow-hidden bg-lilac p-5 sm:h-[600px] sm:p-9"><svg viewBox="0 0 900 600" preserveAspectRatio="xMidYMid slice" aria-hidden="true" className="absolute inset-0 size-full"><polygon points="0,60 330,0 250,600 0,600" fill="var(--ink)" /><g fill="var(--marigold)">{[0, 1, 2, 3, 4].map((n) => <circle key={n} cx={690 + n * 62} cy={60 + n * 120} r="66" />)}</g></svg><Stage visit={visit} step={step} id={`${who}-${at}`} /></div>
        <div className="flex min-h-[400px] flex-col p-6 sm:p-8">
          <p className="text-ui text-fg-2">{visit.name}, {visit.age}, {visit.job}. {visit.situation}</p>
          <div className="my-auto py-6" aria-live={playing ? "off" : "polite"}>
            <p className="font-display text-[29px] leading-[35px] tracking-[-0.01em]">“{step.say}”</p>
            <p className="mt-4 flex flex-wrap items-center gap-x-2 text-ui text-fg-2">{step.did}{step.dead && <span className="font-medium text-red">Nothing happened</span>}{step.stopped && <span className="font-medium text-sage">climbOS stopped it there</span>}</p>
          </div>
          <div className="flex items-center justify-between text-meta text-fg-2"><span>Patience left</span><span className="tabular-nums">{step.patience}%</span></div>
          <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-press"><div className={cx("h-full w-full origin-left rounded-full transition-transform duration-500", step.patience < 35 ? "bg-red" : "bg-leaf")} style={{ transform: `scaleX(${step.patience / 100})` }} /></div>
          <div className="mt-5 flex items-center gap-2">
            <IconButton name="chevron-left" title="Earlier step" disabled={at === 0} onClick={() => use(() => setAt(at - 1))} />
            <IconButton name={playing ? "pause" : "play"} title={playing ? "Pause" : "Play"} onClick={() => { touched.current = true; if (!playing && last) setAt(0); setPlaying(!playing); }} />
            <IconButton name="chevron-right" title="Next step" disabled={last} onClick={() => use(() => setAt(at + 1))} />
            <span className="ml-auto text-meta tabular-nums text-fg-2">Step {at + 1} of {visit.steps.length}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
