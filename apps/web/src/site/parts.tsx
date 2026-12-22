// The pieces the site's pages are made of.
import Link from "next/link";
import type { ReactNode } from "react";
import { Icon } from "@/ui/kit";
import { cx, wrap } from "./look";
import { Mosaic } from "./home/mosaic";
import { page, type Path } from "./pages";
import { Second } from "./second";
import { openings } from "./state";
export { wrap };

export const big = "font-display text-[36px] leading-[38px] tracking-[-0.04em] text-balance sm:text-[52px] sm:leading-[54px]", lede = "text-site-lede text-fg-2 text-pretty", link = "rounded-tiny text-sage underline underline-offset-3 hover:text-fg";
const button = "inline-flex h-11 items-center rounded-control px-5 text-[15px] font-medium";
export const solid = `${button} bg-fg text-surface hover:opacity-90`, quiet = `${button} border border-line-3 bg-surface text-fg hover:border-fg-3`, limeButton = `${button} bg-lime text-lime-ink hover:bg-lime-hover`;

/** The two buttons every page leads to. They follow the switch in Admin: people sign up when it's on, and read the example report when it's off. */
export async function Start({ center = false, onLime = false }: { center?: boolean; onLime?: boolean }) {
  const { signUp } = await openings(), first = onLime ? `${button} bg-lime-ink text-white hover:opacity-90` : limeButton, second = onLime ? `${button} border border-lime-ink/40 text-lime-ink hover:border-lime-ink` : quiet, note = onLime ? "text-lime-ink" : "text-fg-2";
  return (
    <div>
      <div className={cx("flex flex-wrap gap-2.5", center && "justify-center")}>
        {signUp ? <><Link href="/sign-in?new=1" className={first}>Sign up</Link><a href="/sample" className={second}>Read an example report</a></> : <><a href="/sample" className={first}>Read an example report</a><Second className={second} /></>}
      </div>
      {!signUp && <p className={cx("mt-3 text-ui", note)}>climbOS is invite only for now. Already invited? <Link href="/sign-in" className={onLime ? "rounded-tiny underline underline-offset-3" : link}>Sign in</Link></p>}
    </div>
  );
}
/** The top of an inner page: its headline on lime, then its screen. */
export function Top({ title, children, picture, start = true }: { title: string; children: ReactNode; picture?: ReactNode; start?: boolean }) {
  return (
    <section className={cx("bg-lime text-lime-ink", picture ? "pb-14 sm:pb-20" : "pb-16 sm:pb-24")}>
      <div className={cx(wrap, "pt-14 text-center sm:pt-20")}>
        <h1 className="mx-auto max-w-[19ch] font-display text-[46px] leading-[47px] tracking-[-0.045em] text-balance sm:text-[80px] sm:leading-[81px]">{title}</h1>
        <div className="mx-auto mt-6 max-w-[42rem] text-[18px] leading-7 text-pretty">{children}</div>
        {start && <div className="mt-8"><Start center onLime /></div>}
        {picture && <div className="mt-12 text-left sm:mt-14">{picture}</div>}
      </div>
    </section>
  );
}
export function Questions({ list, title = "Questions people ask" }: { list: readonly (readonly [string, string])[]; title?: string }) {
  return (
    <section className={`${wrap} grid gap-x-16 gap-y-8 py-20 sm:py-28 lg:grid-cols-[360px_1fr]`}>
      <h2 className="font-display text-[40px] leading-[42px] tracking-[-0.04em] text-balance sm:text-[56px] sm:leading-[58px]">{title}</h2>
      <div className="border border-ink/60">{list.map(([q, a]) => <details key={q} className="group border-b border-ink/60 last:border-b-0"><summary className="flex list-none items-start gap-4 px-6 py-6 font-display text-[23px] leading-7 tracking-[-0.025em] hover:bg-lime-soft sm:px-8 [&::-webkit-details-marker]:hidden">{q}<Icon name="chevron-down" size={12} className="ml-auto mt-1.5 text-fg-3 transition-transform duration-150 group-open:rotate-180" /></summary><p className="max-w-[46rem] px-6 pb-7 text-[16px] sm:px-8 leading-[26px] text-fg-2">{a}</p></details>)}</div>
    </section>
  );
}
export const Closing = ({ title = "Find out what they’d say about yours" }: { title?: string }) => <Mosaic><h2 className="huge">{title}</h2><div className="mt-8"><Start center onLime /></div></Mosaic>;
/** Links to other pages, each with what it is about. */
export function More({ title, paths }: { title: string; paths: Path[] }) {
  return <section className={`${wrap} pb-20 sm:pb-28`}><h2 className={big}>{title}</h2><ul className={cx("mt-9 grid gap-4 md:grid-cols-2", paths.length === 4 ? "xl:grid-cols-4" : "lg:grid-cols-3")}>{paths.map(page).map((p) => <li key={p.path}><Link href={p.path} className="group flex h-full min-h-[230px] flex-col border border-ink/60 bg-surface p-6 hover:bg-lime-soft"><span className="font-display text-[29px] leading-8 tracking-[-0.03em]">{p.name}</span><span className="mt-2.5 text-[16px] leading-6 text-fg-2">{p.description}</span><Icon name="arrow-right" size={15} className="ml-auto mt-auto transition-transform group-hover:translate-x-1" /></Link></li>)}</ul></section>;
}
/** Things with a name and a sentence, as plain text in two columns. */
export function Facets({ items, className }: { items: readonly (readonly [string, ReactNode])[]; className?: string }) {
  return <dl className={cx("grid gap-x-12 gap-y-9 sm:grid-cols-2", className)}>{items.map(([t, d]) => <div key={t}><dt className="font-display text-site-title">{t}</dt><dd className="mt-2 text-[15px] leading-6 text-fg-2">{d}</dd></div>)}</dl>;
}
export const MadeUp = ({ className }: { className?: string }) => <p className={cx("max-w-[44rem] text-ui text-fg-2", className)}>Larkmoor Tea is a shop we made up, and we drew its screens and wrote what these people say. In your tests, they look at the real thing and Claude plays them.</p>;
