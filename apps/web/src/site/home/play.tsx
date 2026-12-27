"use client";
// The parts of the home page that answer when you touch them, and the ones that start when they come into view.
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Hill } from "../hill";
import { cx } from "../look";
import { Shop } from "../mock/shop";
import { Icon, Slider } from "@/ui/kit";

/** Marks its box once it has been seen. Before the page's code runs, and without it, everything is simply there. */
export function InView({ children, className, at = 0.45 }: { children: ReactNode; className?: string; at?: number }) {
  const box = useRef<HTMLDivElement>(null), [seen, setSeen] = useState<"yes" | "no">();
  useEffect(() => { const o = new IntersectionObserver(([e]) => { if (e!.isIntersecting) { setSeen("yes"); o.disconnect(); } else setSeen("no"); }, { threshold: at }); o.observe(box.current!); return () => o.disconnect(); }, [at]);
  return <div ref={box} data-in={seen} className={className}>{children}</div>;
}
/** "2 of 6" or "$9.50", counted up to once it is on screen. */
export function Count({ to }: { to: string }) {
  const box = useRef<HTMLSpanElement>(null), [shown, setShown] = useState(to);
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const [, before = "", digits = "0", after = ""] = /^(\D*)([\d.]+)(.*)$/.exec(to) ?? [], end = Number(digits), places = digits.split(".")[1]?.length ?? 0; let frame = 0;
    const o = new IntersectionObserver(([e]) => {
      if (!e!.isIntersecting) return; o.disconnect(); const start = performance.now();
      const step = (now: number) => { const t = Math.min(1, (now - start) / 900); setShown(`${before}${(end * (1 - (1 - t) ** 4)).toFixed(places)}${after}`); if (t < 1) frame = requestAnimationFrame(step); };
      frame = requestAnimationFrame(step);
    }, { threshold: 0.8 });
    o.observe(box.current!); return () => { o.disconnect(); cancelAnimationFrame(frame); };
  }, [to]);
  return <span ref={box} className="tabular-nums"><span aria-hidden="true">{shown}</span><span className="sr-only">{to}</span></span>;
}
/** A page the way somebody else sees it, with a round window that shows it the way you do. It follows the pointer, or a finger. */
export function Lens({ theirs, yours }: { theirs: ReactNode; yours: ReactNode }) {
  const top = useRef<HTMLDivElement>(null), ring = useRef<HTMLSpanElement>(null);
  const move = (e: React.PointerEvent<HTMLDivElement>, open = true) => {
    const b = e.currentTarget.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top, s = top.current!.style;
    s.setProperty("--x", `${x}px`); s.setProperty("--y", `${y}px`); s.setProperty("--r", open ? "66px" : "0px");
    ring.current!.style.transform = `translate(${x - 66}px, ${y - 66}px) scale(${open ? 1 : 0.9})`; ring.current!.style.opacity = open ? "1" : "0";
  };
  return (
    <div className="absolute inset-0 touch-pan-y overflow-hidden rounded-panel" onPointerMove={(e) => move(e)} onPointerDown={(e) => move(e)} onPointerLeave={(e) => move(e, false)} onPointerCancel={(e) => move(e, false)}>
      {theirs}<div ref={top} className="lens absolute inset-0 bg-[#fffaf0]">{yours}</div><span ref={ring} className="pointer-events-none absolute left-0 top-0 size-[132px] rounded-full border-2 border-white opacity-0 shadow-lg transition-opacity duration-200" />
    </div>
  );
}
const BANDS: { name: string; start: number; says: [string, string, string] }[] = [
  { name: "Patience", start: 24, says: ["Leaves at the first surprise", "Puts up with a few surprises", "Keeps trying until it works"] }, { name: "Attention", start: 38, says: ["Looks at pictures and headlines", "Skims, and stops at prices", "Reads every word"] }, { name: "Worry about price", start: 81, says: ["Doesn’t look at the total", "Compares before buying", "Leaves over a delivery charge"] },
];
/** Describe somebody, and see what each slider does to them. */
export function Describe() {
  const [v, setV] = useState(BANDS.map((b) => b.start));
  return <div className="mt-3 space-y-1.5">{BANDS.map((b, n) => <div key={b.name}><p className="flex items-baseline justify-between gap-3 text-ui font-medium">{b.name}<span className="text-meta font-normal text-[#5c6058]">{b.says[Math.min(2, Math.floor(v[n]! / 34))]}</span></p><Slider label={b.name} value={v[n]!} max={100} valueText={b.says[Math.min(2, Math.floor(v[n]! / 34))]} onChange={(x) => setV(v.map((y, k) => (k === n ? x : y)))} className="[&>*]:h-6!" /></div>)}</div>;
}
/** The shop's last button. It's a real one, and climbOS steps in front of it. */
export function LastButton() {
  const [tries, setTries] = useState(0), [off, setOff] = useState(false), timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const press = () => { setOff(true); clearTimeout(timer.current); timer.current = setTimeout(() => { setTries((n) => n + 1); setOff(false); }, 280); };
  return (
    <div className="relative min-h-[540px] overflow-clip"><Hill tone="lime" />
      <div className="absolute left-1/2 top-12 w-[290px] -translate-x-1/2"><div className="handset"><div className="mock phone h-[580px] bg-[#fffaf0]"><Shop page="basket" typed="ingrid.solberg@example.com" onOrder={press} /></div></div></div>
      <p role="status" data-off={off} className="toast lifted absolute bottom-8 left-1/2 flex w-max max-w-[92%] -translate-x-1/2 items-center gap-3 p-3.5 pr-5 text-[15px] [translate:0]! [transform:translateX(-50%)] data-[off=true]:[transform:translate(-50%,26px)]"><span className="grid size-9 shrink-0 place-items-center rounded-control bg-lime-soft text-sage"><Icon name="hand" size={16} /></span><span><span className="block font-medium">{tries < 2 ? "climbOS stopped it there" : `Stopped ${tries} times now`}</span><span className="block text-ui text-[#5c6058]">{tries ? "Your order was never sent" : "Go on, press “Place order”"}</span></span></p>
    </div>
  );
}
/** The four sizes of a website test. Picking one brings that many people up the hill. */
export function Prices({ sizes, children }: { sizes: { visitors: number; credits: number; dollars: string }[]; children: ReactNode }) {
  const [on, setOn] = useState(1), many = sizes[on]?.visitors ?? 10;
  return (
    <div className="grid overflow-clip rounded-panel border border-line-2 bg-surface shadow-xs lg:grid-cols-2">
      <div className="relative overflow-clip p-7 pb-40 text-lime-ink sm:p-12 sm:pb-44"><Hill tone="lime" /><div className="relative">{children}</div>
        <div aria-hidden="true" className="absolute inset-x-7 bottom-7 grid grid-cols-[repeat(17,minmax(0,1fr))] gap-x-1.5 sm:grid-cols-[repeat(25,minmax(0,1fr))] gap-y-2.5 sm:inset-x-12">{Array.from({ length: 50 }, (_, n) => <span key={n} className="person mx-auto block w-full max-w-4" style={{ transform: n < many ? "none" : "translateY(18px) scale(0.6)", opacity: n < many ? 1 : 0, transitionDelay: `${(n < many ? n : 50 - n) * 9}ms` }}><span className="mx-auto block aspect-square w-[62%] rounded-full bg-white" /><span className="mt-0.5 block aspect-[2/1] w-full rounded-t-full bg-white" /></span>)}</div>
      </div>
      <div role="radiogroup" aria-label="How many visitors" className="flex flex-col gap-2 p-3 sm:p-4">{sizes.map((s, n) => (
        <button key={s.visitors} type="button" role="radio" aria-checked={n === on} tabIndex={n === on ? 0 : -1} onClick={() => setOn(n)} onPointerEnter={(e) => { if (e.pointerType === "mouse") setOn(n); }}
          onKeyDown={(e) => { const by = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key]; if (!by) return; e.preventDefault(); const to = (n + by + sizes.length) % sizes.length; setOn(to); (e.currentTarget.parentElement!.children[to] as HTMLElement).focus(); }}
          className={cx("flex flex-1 items-center justify-between gap-6 rounded-card border px-5 py-5 text-left sm:px-7", n === on ? "border-leaf bg-[#f7fdf0] shadow-[0_0_0_1px_var(--leaf)]" : "border-line-2 hover:border-line-3")}><span className="text-[17px]">{s.visitors} visitors to a website</span><span className="text-right"><span className="block whitespace-nowrap font-display text-[34px] leading-9 tracking-[-0.03em] tabular-nums"><span className="mr-2 font-sans text-[15px] tracking-normal text-fg-2">about</span>{s.dollars}</span><span className="block text-ui text-fg-2 tabular-nums">{s.credits.toLocaleString("en-US")} credits</span></span></button>))}</div>
    </div>
  );
}
