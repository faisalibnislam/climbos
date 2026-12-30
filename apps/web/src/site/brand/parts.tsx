/* eslint-disable @next/next/no-img-element */
// What the brand page's sections are built from.
import type { CSSProperties, ReactNode } from "react";
import { cx } from "../look";
import { SectionLink } from "./copy";
import { Seen } from "./live";

/** Eleven small steps, one for each section, green as far as this one. */
const Way = ({ at }: { at: number }) => <span aria-hidden="true" className="mb-1 flex h-8 shrink-0 max-[359px]:hidden items-end sm:mb-0 sm:h-12">{Array.from({ length: 11 }, (_, n) => <span key={n} className={cx("brand-rise w-1.5 rounded-tl-[3px] sm:w-3.5 sm:rounded-tl-[6px]", n < at ? "bg-leaf" : n === at ? "bg-fg" : "bg-line-2")} style={{ height: `${((n + 1) / 11) * 100}%`, "--n": n } as CSSProperties} />)}</span>;
/** One section: its heading takes the jump, and stops clear of whatever is stuck to the top of the window. */
export function Part({ id, at, title, intro, children }: { id: string; at: number; title: string; intro?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id}>
      <Seen className="flex items-end justify-between gap-4"><div className="flex items-center gap-1"><h2 id={id} tabIndex={-1} className="scroll-mt-34 font-display text-[38px] leading-[42px] min-[380px]:text-[42px] min-[380px]:leading-[44px] tracking-[-0.035em] outline-none sm:text-[68px] sm:leading-[71px] lg:scroll-mt-26">{title}</h2><SectionLink id={id} name={title} /></div><Way at={at} /></Seen>
      {intro && <p className="mt-2 max-w-[36rem] text-[17px] leading-[26px] text-fg-2 text-pretty sm:text-site-lede">{intro}</p>}
      <div className="mt-5 space-y-8 sm:mt-8 sm:space-y-12">{children}</div>
    </section>
  );
}
export function Block({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return <div><h3 className="font-display text-[24px] leading-7 tracking-[-0.02em] sm:text-[28px] sm:leading-8">{title}</h3>{note && <p className="mt-1 max-w-[38rem] text-[15px] leading-6 text-fg-2 text-pretty">{note}</p>}<div className="mt-4 sm:mt-5">{children}</div></div>;
}
export type Pin = { /** Where on the picture, in percent. */ at: [number, number]; say: string };
const Dot = ({ n, className, style }: { n: number; className?: string; style?: CSSProperties }) => <span aria-hidden="true" className={cx("grid size-6 shrink-0 place-items-center rounded-full bg-lime-ink text-[12px] font-semibold tabular-nums text-white", className)} style={style}>{n}</span>;
/** A picture of the real thing with numbered places on it. Phones get the small file. */
export function Shown({ src, small, alt, w, h, wide = 1100, pins = [], className }: { src: string; small?: string; alt: string; w: number; h: number; /** How wide it gets on a large screen. */ wide?: number; pins?: Pin[]; className?: string }) {
  return <div className={cx("relative", className)}><div className="overflow-hidden rounded-panel border border-line-2 bg-surface shadow-sm"><img src={src} srcSet={small ? `${small} ${w > 1300 ? 900 : w > 1000 ? 760 : 560}w, ${src} ${w}w` : undefined} sizes={small ? `(max-width: 767px) 300px, ${wide}px` : undefined} alt={alt} width={w} height={h} loading="lazy" decoding="async" className="block h-auto w-full" /></div>{pins.map((p, n) => <Dot key={p.say} n={n + 1} className="absolute -translate-x-1/2 -translate-y-1/2 ring-2 ring-white" style={{ left: `${p.at[0]}%`, top: `${p.at[1]}%` }} />)}</div>;
}
export const Lessons = ({ list, className }: { list: string[]; className?: string }) => <ol className={cx("grid gap-x-8 gap-y-2.5 md:grid-cols-3", className)}>{list.map((say, n) => <li key={say} className="flex gap-2.5 text-[15px] leading-6"><Dot n={n + 1} />{say}</li>)}</ol>;
/** Pictures side by side, for the thumb. */
export const Slide = ({ label, children, className }: { label: string; children: ReactNode; className?: string }) => <div role="region" aria-label={label} tabIndex={0} className={cx("brand-row", className)}>{children}</div>;
/** Pictures of things with the brand on them, as large as the page allows. On a phone they run from edge to edge. */
export const Goods = ({ list }: { list: { file: string; name: string; alt: string; look?: "wide" | "tall" }[] }) => <ul className="grid grid-cols-2 gap-x-2 gap-y-6 max-sm:-mx-5 sm:gap-4">{list.map(({ file, name, alt, look }) => <li key={file} className={look === "tall" ? "" : look === "wide" ? "col-span-2" : "max-sm:col-span-2"}><Seen><figure className="brand-climb"><div className={cx("relative overflow-clip sm:rounded-panel", look === "tall" ? "aspect-[4/5]" : "aspect-[3/2]")}><img src={`/site/goods/${file}-m.webp`} srcSet={`/site/goods/${file}-s.webp 900w, /site/goods/${file}-m.webp 1400w, /site/goods/${file}.webp 2400w`} sizes={look === "tall" ? "(max-width: 639px) 80vw, 850px" : look === "wide" ? "(max-width: 1023px) 100vw, 1040px" : "(max-width: 639px) 100vw, 520px"} alt={alt} width={2400} height={1600} loading="lazy" decoding="async" className="brand-near absolute inset-0 size-full object-cover" /></div><figcaption className="mt-2.5 text-[14px] font-medium leading-5 max-sm:px-5">{name}</figcaption></figure></Seen></li>)}</ul>;
/** One email, as it arrives. `plain` is the large one, which runs into the foot of its picture. */
export const Mail = ({ file, h, alt, plain }: { file: string; h: number; alt: string; plain?: boolean }) => <img src={`/site/mail/${file}.webp`} srcSet={`/site/mail/${file}-s.webp 760w, /site/mail/${file}.webp 1200w`} sizes={plain ? "(max-width: 639px) 94vw, 600px" : "(max-width: 1023px) 300px, 340px"} alt={alt} width={1200} height={h} loading="lazy" decoding="async" className={cx("block h-auto w-full", plain ? "-mb-px rounded-t-panel shadow-lg" : "rounded-panel border border-line-2")} />;
/** A post or an ad. It keeps its shape, whichever side it is sized by. */
export const Piece = ({ file, w, h, alt, className, n }: { file: string; w: number; h: number; alt: string; className?: string; n?: number }) => <img src={`/site/social/${file}.webp`} alt={alt} width={w} height={h} loading="lazy" decoding="async" className={cx("block max-w-none", /\bh-/.test(className ?? "") ? "w-auto rounded-card" : "h-auto rounded-tiny", className)} style={n ? ({ "--n": n } as CSSProperties) : undefined} />;
