// The pieces the site's pages are made of.
import Link from "next/link";
import type { ReactNode } from "react";
import { Icon } from "@/ui/kit";
import { cx, wrap } from "./look";
import { page, type Path } from "./pages";
import { Second } from "./second";
import { openings } from "./state";
export { wrap };

export const big = "font-display text-site-display text-balance", lede = "text-site-lede text-fg-2 text-pretty", link = "rounded-tiny text-sage underline underline-offset-3 hover:text-fg";
const button = "inline-flex h-11 items-center rounded-control px-5 text-[15px] font-medium";
export const solid = `${button} bg-fg text-surface hover:opacity-90`, quiet = `${button} border border-line-3 bg-surface text-fg hover:border-fg-3`, limeButton = `${button} bg-lime text-lime-ink hover:bg-lime-hover`;

/** The two buttons every page leads to. They follow the switch in Admin: people sign up when it's on, and read the example report when it's off. */
export async function Start({ center = false }: { center?: boolean }) {
  const { signUp } = await openings();
  return (
    <div>
      <div className={cx("flex flex-wrap gap-2.5", center && "justify-center")}>
        {signUp ? <><Link href="/sign-in?new=1" className={limeButton}>Sign up</Link><a href="/sample" className={quiet}>Read an example report</a></> : <><a href="/sample" className={limeButton}>Read an example report</a><Second className={quiet} /></>}
      </div>
      {!signUp && <p className="mt-3 text-ui text-fg-2">climbOS is invite only for now. Already invited? <Link href="/sign-in" className={link}>Sign in</Link></p>}
    </div>
  );
}
/** The top of an inner page: its headline beside what it says, then its screen. */
export function Top({ title, children, picture, start = true }: { title: string; children: ReactNode; picture?: ReactNode; start?: boolean }) {
  return (
    <section className={cx(wrap, "pt-14 sm:pt-20", picture ? "pb-16 sm:pb-24" : "pb-4")}>
      <h1 className="max-w-[18ch] font-display text-[40px] leading-[45px] tracking-[-0.02em] text-balance sm:text-[62px] sm:leading-[67px]">{title}</h1>
      <div className="mt-6 grid gap-7 lg:grid-cols-[minmax(0,40rem)_auto] lg:items-end lg:justify-between"><div className={lede}>{children}</div>{start && <Start />}</div>
      {picture && <div className="mt-12 sm:mt-14">{picture}</div>}
    </section>
  );
}
export function Questions({ list, title = "Questions people ask" }: { list: readonly (readonly [string, string])[]; title?: string }) {
  return (
    <section className={`${wrap} grid gap-x-16 gap-y-8 py-20 sm:py-24 lg:grid-cols-[360px_1fr]`}>
      <h2 className={big}>{title}</h2>
      <div className="border-t border-line-2">{list.map(([q, a]) => <details key={q} className="group border-b border-line-2"><summary className="flex list-none items-start gap-4 py-5 text-[17px] font-medium leading-6 [&::-webkit-details-marker]:hidden">{q}<Icon name="chevron-down" size={12} className="ml-auto mt-1.5 text-fg-3 transition-transform duration-150 group-open:rotate-180" /></summary><p className="max-w-[42rem] pb-6 text-[16px] leading-[26px] text-fg-2">{a}</p></details>)}</div>
    </section>
  );
}
export function Closing({ title = "Find out what they’d say about yours" }: { title?: string }) {
  return <section className="bg-lime-soft py-20 sm:py-28"><div className={`${wrap} flex flex-col gap-9 lg:flex-row lg:items-end lg:justify-between`}><h2 className="max-w-[16ch] font-display text-[40px] leading-[45px] tracking-[-0.02em] text-balance sm:text-[60px] sm:leading-[65px]">{title}</h2><Start /></div></section>;
}
/** Links to other pages, each with what it is about. */
export function More({ title, paths }: { title: string; paths: Path[] }) {
  return <section className={`${wrap} pb-20 sm:pb-24`}><h2 className="font-display text-site-headline">{title}</h2><ul className="mt-6 border-t border-line-2">{paths.map(page).map((p) => <li key={p.path} className="border-b border-line-2"><Link href={p.path} className="grid gap-x-10 gap-y-1 py-5 hover:bg-surface-2 sm:grid-cols-[320px_1fr]"><span className="text-[17px] font-medium leading-6">{p.name}</span><span className="text-[15px] leading-6 text-fg-2">{p.description}</span></Link></li>)}</ul></section>;
}
/** Things with a name and a sentence, as plain text in two columns. */
export function Facets({ items, className }: { items: readonly (readonly [string, ReactNode])[]; className?: string }) {
  return <dl className={cx("grid gap-x-12 gap-y-9 sm:grid-cols-2", className)}>{items.map(([t, d]) => <div key={t}><dt className="font-display text-site-title">{t}</dt><dd className="mt-2 text-[15px] leading-6 text-fg-2">{d}</dd></div>)}</dl>;
}
export const MadeUp = ({ className }: { className?: string }) => <p className={cx("max-w-[44rem] text-ui text-fg-2", className)}>Larkmoor Tea is a shop we made up, and we wrote what these people say. The screen is one climbOS really shows its visitors. In your tests, Claude plays them.</p>;
