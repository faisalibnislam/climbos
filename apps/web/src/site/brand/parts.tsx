/* eslint-disable @next/next/no-img-element */
// What the brand page's sections are built from.
import type { ReactNode } from "react";
import { cx } from "../look";
import { SectionLink } from "./copy";

/** One section: its heading takes the jump, and stops clear of whatever is stuck to the top of the window. */
export function Part({ id, title, intro, children }: { id: string; title: string; intro?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="border-t border-line-2 pt-14 first:border-0 first:pt-0 sm:pt-20">
      <div className="flex items-center gap-2"><h2 id={id} tabIndex={-1} className="scroll-mt-36 font-display text-[36px] leading-[38px] tracking-[-0.03em] outline-none sm:text-[52px] sm:leading-[54px] lg:scroll-mt-26">{title}</h2><SectionLink id={id} name={title} /></div>
      {intro && <p className="mt-4 max-w-[42rem] text-site-lede text-fg-2 text-pretty">{intro}</p>}
      <div className="mt-10 space-y-14 sm:space-y-18">{children}</div>
    </section>
  );
}
export function Block({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return <div><h3 className="font-display text-[26px] leading-8 tracking-[-0.02em]">{title}</h3>{note && <p className="mt-2 max-w-[42rem] text-[16px] leading-[26px] text-fg-2 text-pretty">{note}</p>}<div className="mt-6">{children}</div></div>;
}
export const Caption = ({ children, className }: { children: ReactNode; className?: string }) => <p className={cx("mt-3 max-w-[42rem] text-[14px] leading-[22px] text-fg-2", className)}>{children}</p>;

export type Pin = { /** Where on the picture, in percent. */ at: [number, number]; say: string };
const Dot = ({ n, className, style }: { n: number; className?: string; style?: React.CSSProperties }) => <span aria-hidden="true" className={cx("grid size-6 shrink-0 place-items-center rounded-full bg-lime-ink text-[12px] font-semibold tabular-nums text-white", className)} style={style}>{n}</span>;
/** A picture of the real thing with numbered places on it, and what each one teaches. */
export function Shown({ src, alt, w, h, pins = [], className }: { src: string; alt: string; w: number; h: number; pins?: Pin[]; className?: string }) {
  return <div className={cx("relative", className)}><div className="overflow-hidden rounded-panel border border-line-2 bg-surface shadow-sm"><img src={src} alt={alt} width={w} height={h} loading="lazy" decoding="async" className="block h-auto w-full" /></div>{pins.map((p, n) => <Dot key={p.say} n={n + 1} className="absolute -translate-x-1/2 -translate-y-1/2 ring-2 ring-white" style={{ left: `${p.at[0]}%`, top: `${p.at[1]}%` }} />)}</div>;
}
export const Lessons = ({ list, from = 1, className }: { list: string[]; from?: number; className?: string }) => <ol className={cx("space-y-3.5", className)}>{list.map((say, n) => <li key={say} className="flex gap-3 text-[15px] leading-6"><Dot n={n + from} /><span className="max-w-[36rem]">{say}</span></li>)}</ol>;
/** Rules that stand on their own, without a picture to point at. */
export const Rules = ({ list, className }: { list: string[]; className?: string }) => <ul className={cx("space-y-3", className)}>{list.map((say) => <li key={say} className="flex gap-3 text-[15px] leading-6"><span aria-hidden="true" className="mt-[9px] size-1.5 shrink-0 rounded-full bg-leaf" /><span className="max-w-[40rem]">{say}</span></li>)}</ul>;
