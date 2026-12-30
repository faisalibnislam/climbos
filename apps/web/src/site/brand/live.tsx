"use client";
/* eslint-disable @next/next/no-img-element */
// The parts of the brand page that move or answer a touch.
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Icon, Segmented } from "@/ui/kit";
import { Hero } from "../home/hero";
import { cx } from "../look";
import { Value } from "./copy";
import { LogoReveal, type Player } from "./reveal";

const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
/** Lets what is inside wait below the window, and plays it once when it comes into view. */
export function Seen({ children, className, style }: { children: ReactNode; className?: string; style?: CSSProperties }) {
  const box = useRef<HTMLDivElement>(null), [seen, setSeen] = useState<"yes" | "no" | undefined>();
  useEffect(() => {
    if (still() || box.current!.getBoundingClientRect().top < innerHeight) return;
    setSeen("no"); const o = new IntersectionObserver(([e]) => { if (e!.isIntersecting) { setSeen("yes"); o.disconnect(); } }, { rootMargin: "0px 0px -14% 0px" });
    o.observe(box.current!); return () => o.disconnect();
  }, []);
  return <div ref={box} data-seen={seen} className={className} style={style}>{children}</div>;
}
/** The logo at the top of the page. It climbs once as the page opens, and again whenever someone presses it. */
export function Opening() {
  const player = useRef<Player>(null), [ready, setReady] = useState(false);
  useEffect(() => { if (!still()) player.current?.replay(); setReady(true); }, []);
  return <button type="button" aria-label="Play the climbOS logo" onClick={() => player.current?.replay()} className="lifted brand-in relative mt-7 grid min-h-[180px] w-full flex-1 place-items-center p-7 sm:mt-9 sm:min-h-[220px]"><span className={cx("grid w-full place-items-center", !ready && "brand-hold")}><LogoReveal kind="signature" player={player} className="h-auto w-[min(100%,980px)] sm:w-[min(90%,980px)] lg:w-[min(78%,980px)]" /></span><Icon name="rotate-left" size={13} className="absolute bottom-4 right-4 text-fg-3" /></button>;
}
/** Two or more views of one thing, with a switch above them. */
export function Choose({ label, options, children }: { label: string; options: { id: string; title: string }[]; children: ReactNode[] }) {
  const [on, setOn] = useState(options[0]!.id);
  return <div><div className="brand-touch mb-4"><Segmented label={label} value={on} options={options} onChange={setOn} /></div>{children.map((c, n) => <div key={options[n]!.id} hidden={options[n]!.id !== on} className="rise">{c}</div>)}</div>;
}

export type Green = { name: string; token: string; hex: string; rgb: string; use: string; ink: string };
/** The greens as steps. The one that is pressed becomes the ground the others stand on. */
export function Greens({ list }: { list: Green[] }) {
  const [at, setAt] = useState(0), g = list[at]!;
  return (
    <div>
      <Seen className="flex h-[210px] items-end sm:h-[330px]">
        {list.map((c, n) => <button key={c.token} type="button" aria-pressed={n === at} aria-label={`${c.name}, ${c.hex}`} onClick={() => setAt(n)} className="brand-rise relative min-w-0 flex-1 rounded-tl-[14px] text-left focus-visible:z-10 sm:rounded-tl-[20px]" style={{ background: c.hex, color: c.ink, height: `${40 + n * 10}%`, "--n": n } as CSSProperties}><span className="absolute left-4 top-4 text-[14px] font-medium leading-5 max-md:hidden">{c.name}</span><span aria-hidden="true" className={cx("absolute bottom-4 left-1/2 size-2.5 -translate-x-1/2 rounded-full bg-current transition-[scale,opacity] duration-200", n === at ? "" : "scale-50 opacity-0")} /></button>)}
      </Seen>
      <div aria-live="polite" className="brand-ground rounded-b-panel p-5 sm:p-8" style={{ background: g.hex, color: g.ink }}>
        <div key={g.token} className="rise"><p className="font-display text-[34px] leading-9 tracking-[-0.03em] sm:text-[46px] sm:leading-[50px]">{g.name}</p><p className="mt-1.5 text-[15px] leading-6">{g.use}</p>
          <p className="mt-3 flex flex-wrap gap-x-6 [&_*]:text-inherit"><Value text={g.hex} name={g.name} /><Value text={g.rgb} name={`${g.name} in RGB`} /><Value text={g.token} name="the token" /></p></div>
      </div>
    </div>
  );
}
export type Place = { place: string; short: string; height: number; ground: string; dark?: boolean };
/** The logo as large as it really is in each place. */
export function Sizes({ list }: { list: Place[] }) {
  const [at, setAt] = useState(0), p = list[at]!;
  return (
    <div className="overflow-hidden rounded-panel border border-line-2 bg-surface">
      <div className="brand-ground relative grid h-40 place-items-center sm:h-52" style={{ background: p.ground }}><img key={p.place} src={p.dark ? "/brand/climbos-logo-dark.svg" : "/brand/climbos-logo.svg"} alt="climbOS" className="rise w-auto" style={{ height: p.height }} width={Math.round((p.height * 2939) / 512)} height={p.height} /><span className={cx("absolute bottom-3 right-4 text-ui tabular-nums", p.dark ? "text-white/80" : "text-lime-ink")}>{p.height} px high</span></div>
      <div role="group" aria-label="Where the logo is" className="grid grid-cols-3 gap-1 border-t border-line-2 p-1.5 sm:grid-cols-6">{list.map((x, n) => <button key={x.place} type="button" aria-pressed={n === at} aria-label={x.place} onClick={() => setAt(n)} className={cx("h-11 rounded-control text-[14px]", n === at ? "bg-lime-soft font-medium" : "text-fg-2 hover:bg-hover")}>{x.short}</button>)}</div>
    </div>
  );
}
export type Tone = { tone: string; name: string; use: string; hexes: string[] };
/** The hills in their four lights. */
export function Terraces({ list }: { list: Tone[] }) {
  const [at, setAt] = useState(0), t = list[at]!, [asked, setAsked] = useState<number[]>([0]);
  return (
    <div className="overflow-hidden rounded-panel border border-line-2 bg-surface">
      <div className="relative aspect-[4/3] overflow-clip bg-lime sm:aspect-[2/1]">{list.map((x, n) => asked.includes(n) && <img key={x.tone} src={`/site/brand/hill-${x.tone}.webp`} srcSet={`/site/brand/hill-${x.tone}.webp 800w, /site/hills/${x.tone}.webp 1400w`} sizes="(max-width: 1023px) 60vw, 1100px" alt={n === at ? `Terraces in the ${x.name} colors` : ""} aria-hidden={n !== at} width={1400} height={900} loading="lazy" className={cx("drift absolute inset-0 size-full object-cover transition-opacity duration-500", n === at ? "opacity-100" : "opacity-0")} />)}</div>
      <div className="flex h-5" aria-hidden="true">{t.hexes.map((c, n) => <span key={n} className="brand-ground flex-1" style={{ background: c }} />)}</div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 p-1.5"><div role="group" aria-label="Light on the hills" className="grid flex-1 grid-cols-4 gap-1 sm:max-w-[420px]">{list.map((x, n) => <button key={x.tone} type="button" aria-pressed={n === at} onClick={() => { setAsked((a) => (a.includes(n) ? a : [...a, n])); setAt(n); }} className={cx("h-11 rounded-control text-[14px]", n === at ? "bg-lime-soft font-medium" : "text-fg-2 hover:bg-hover")}>{x.name}</button>)}</div><p className="px-2 pb-2 text-ui text-fg-2 max-sm:w-full sm:pb-0">{t.use}</p></div>
    </div>
  );
}
/** The hillside of the home page itself, fetched only when someone comes near it. */
export function Climb() {
  const box = useRef<HTMLDivElement>(null), [near, setNear] = useState(false);
  useEffect(() => { const o = new IntersectionObserver(([e]) => { if (e!.isIntersecting) { setNear(true); o.disconnect(); } }, { rootMargin: "700px 0px" }); o.observe(box.current!); return () => o.disconnect(); }, []);
  return <div ref={box} className="grain relative aspect-[800/755] overflow-hidden rounded-panel bg-lime max-sm:-mx-5 max-sm:rounded-none md:aspect-[2/1]">{near && <div className="absolute inset-x-0 bottom-0 [&_p.text-right]:hidden md:[&_.hillside]:mt-0! md:[&_.inset-x-4]:bottom-auto! md:[&_.inset-x-4]:left-5! md:[&_.inset-x-4]:right-auto! md:[&_.inset-x-4]:top-5! md:[&_.inset-x-4]:w-[min(380px,46%)]! md:[&_figure]:min-h-0! md:[&_.lifted]:p-4! max-md:[&_.inset-x-4]:bottom-1.5! max-md:[&_.lifted]:p-2.5! max-md:[&_blockquote]:text-[15px]! max-md:[&_blockquote]:leading-[18px]! max-md:[&_.lifted_button]:size-10! max-md:[&_.lifted>span]:flex-row!"><Hero loop>{null}</Hero></div>}</div>;
}
