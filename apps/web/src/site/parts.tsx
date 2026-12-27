/* eslint-disable @next/next/no-img-element */
// The pieces the site's pages are made of.
import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import { Icon } from "@/ui/kit";
import { btn, cx, wrap } from "./look";
import { Step } from "./hill";
import { Mini } from "./mini";
import { page, type Path } from "./pages";
import { Request } from "./request";
import { openings } from "./state";
export { wrap };

export const big = "font-display text-[36px] leading-[38px] tracking-[-0.03em] text-balance sm:text-[52px] sm:leading-[54px]", lede = "text-site-lede text-fg-2 text-pretty", link = "rounded-tiny text-sage underline underline-offset-3 hover:text-fg";
export const solid = `${btn} bg-fg text-surface hover:opacity-90`, quiet = `${btn} border border-line-2 bg-surface text-fg hover:border-line-3 hover:bg-surface-2`, limeButton = `${btn} bg-lime text-lime-ink hover:bg-lime-hover`;

/** The two buttons every page leads to. They follow the switch in Admin: people sign up when it's on, and request an invitation when it's off. */
export async function Start({ center = false, onLime = false, sample = true, brief = false }: { center?: boolean; onLime?: boolean; /** Off on the example report itself. */ sample?: boolean; /** One short line under the form, beside the faces on the home page’s hill. */ brief?: boolean }) {
  const { signUp } = await openings(), first = onLime ? `${btn} bg-lime-ink text-white hover:bg-[#2f3c29]` : limeButton, second = onLime ? `${btn} border border-line-2 bg-white text-lime-ink hover:bg-white/80` : quiet, note = onLime ? "text-lime-ink" : "text-fg-2";
  if (signUp) return <div className={cx("flex flex-wrap gap-2.5", center && "justify-center")}><Link href="/sign-in?new=1" className={first}>Sign up</Link>{sample && <Link href="/sample" className={second}>Read an example report</Link>}</div>;
  const plain = onLime ? "rounded-tiny underline underline-offset-3" : link;
  return (
    <div>
      <Request onLime={onLime} center={center} />
      <p className={cx("mt-3 text-ui", note)}>{brief ? "We’ll write when there’s a place." : "We’re opening climbOS to a few teams at a time. We’ll write to you when there’s a place."}{sample && <> {brief ? "Or" : "Meanwhile,"} <Link href="/sample" className={plain}>read an example report</Link>.</>}</p>
    </div>
  );
}
/** The top of an inner page: its headline in the sky, then its screen. It starts behind the floating bar. */
export function Top({ title, children, picture, start = true }: { title: string; children: ReactNode; picture?: ReactNode; start?: boolean }) {
  return (
    <section className="grain relative -mt-15 bg-lime text-lime-ink">
      {!picture && <><img src="/site/hills/top.webp" alt="" width={1900} height={420} className="absolute inset-x-0 bottom-0 h-[260px] w-full object-cover object-bottom [mask-image:linear-gradient(transparent,#000_40%)] sm:h-[330px]" /><Step /></>}
      <div className={cx(wrap, "relative pt-32 text-center sm:pt-38", picture ? "pb-14 sm:pb-20" : "pb-56 sm:pb-64")}>
        <h1 className="mx-auto max-w-[20ch] font-display text-[44px] leading-[47px] tracking-[-0.035em] text-balance sm:text-[74px] sm:leading-[77px]">{title}</h1>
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
      <h2 className="font-display text-[40px] leading-[42px] tracking-[-0.035em] text-balance sm:text-[56px] sm:leading-[58px]">{title}</h2>
      <div className="divide-y divide-line-2 self-start rounded-panel border border-line-2 bg-surface shadow-xs">{list.map(([q, a]) => <details key={q} className="group"><summary className="flex list-none items-start gap-4 rounded-panel px-6 py-5 font-display text-[22px] leading-7 tracking-[-0.015em] hover:bg-surface-2 sm:px-8 [&::-webkit-details-marker]:hidden">{q}<Icon name="chevron-down" size={12} className="ml-auto mt-1.5 text-fg-3 transition-transform duration-150 group-open:rotate-180" /></summary><p className="max-w-[46rem] px-6 pb-7 text-[16px] sm:px-8 leading-[26px] text-fg-2">{a}</p></details>)}</div>
    </section>
  );
}
/** The last call, in the sky over a hillside that runs down into the footer. */
export const Closing = ({ title = "Find out what they’d say about yours" }: { title?: string }) => <section className="end grain relative overflow-hidden bg-lime text-lime-ink">{[0, 1, 2, 3, 4, 5].map((n) => <picture key={n}><source media="(max-width: 767px)" srcSet={`/site/hills/close-tall-${n}.webp`} /><img src={`/site/hills/close-${n}.webp`} alt="" width={1900} height={760} loading="lazy" className="far absolute inset-x-0 bottom-0 size-full object-cover object-bottom" style={{ "--d": `${[0, 6, 14, 24, 36, 0][n]}%` } as CSSProperties} /></picture>)}<div className="absolute inset-x-0 bottom-0 h-16 bg-[linear-gradient(transparent,#171f13)]" /><div className="relative mx-auto max-w-[48rem] px-5 pb-[380px] pt-24 text-center sm:pb-[420px] sm:pt-32"><h2 className="huge">{title}</h2><div className="mt-8"><Start center onLime /></div></div></section>;
/** The guides borrow the drawing of what they are about. */
const MINI: Partial<Record<string, string>> = { "/guides/how-to-test-an-email": "/test/emails", "/guides/how-to-test-ad-copy": "/test/ads-and-social", "/guides/simulated-users-or-real-people": "/people", "/guides/why-people-leave-your-website": "/test/websites" };
/** Links to other pages, each with what it is about. */
export function More({ title, paths }: { title: string; paths: Path[] }) {
  return <section className={`${wrap} pb-20 sm:pb-28`}><h2 className={big}>{title}</h2><ul className={cx("mt-9 grid gap-4 md:grid-cols-2", paths.length === 4 ? "xl:grid-cols-4" : "lg:grid-cols-3")}>{paths.map(page).map((p) => <li key={p.path}><Link href={p.path} className="group flex h-full flex-col rounded-panel border border-line-2 bg-surface p-2.5 shadow-xs hover:border-line-3 hover:shadow-sm"><Mini path={MINI[p.path] ?? p.path} /><span className="flex flex-1 flex-col p-3.5"><span className="font-display text-[29px] leading-8 tracking-[-0.03em]">{p.name}</span><span className="mt-2.5 text-[16px] leading-6 text-fg-2">{p.description}</span><Icon name="arrow-right" size={15} className="ml-auto mt-auto transition-transform group-hover:translate-x-1" /></span></Link></li>)}</ul></section>;
}
/** Things with a name and a sentence, as plain text in two columns. */
export function Facets({ items, className }: { items: readonly (readonly [string, ReactNode])[]; className?: string }) {
  return <dl className={cx("grid gap-x-12 gap-y-9 sm:grid-cols-2", className)}>{items.map(([t, d]) => <div key={t}><dt className="font-display text-site-title">{t}</dt><dd className="mt-2 text-[15px] leading-6 text-fg-2">{d}</dd></div>)}</dl>;
}
export const MadeUp = ({ className, all = false }: { className?: string; /** The pictures show more than the shop. */ all?: boolean }) => <p className={cx("max-w-[44rem] text-ui text-[#3d4636]", className)}>{all ? "The shops, the film, the song and the novel don’t exist. We made them up, drew the pictures and wrote what these people say. In your tests, Claude plays them." : "Larkmoor Tea is a shop we made up, and we drew its screens and wrote what these people say. In your tests, they look at the real thing and Claude plays them."}</p>;
