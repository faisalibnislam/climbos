/* eslint-disable @next/next/no-img-element */
import Link from "next/link";
import { COMPARE } from "@/site/blog/posts";
import { ART } from "@/site/blog/compare-art";
import { Closing, Top, wrap } from "@/site/parts";
import { crumbs, Facts, meta } from "@/site/seo";
export const metadata = meta("/compare");
export default function Compare() {
  return (
    <>
      <Facts data={[crumbs([["Comparisons", "/compare"]])]} />
      <Top title="Which way of testing fits?" start={false}><p>climbOS next to five other ways of finding out, and when each of them is the better choice.</p></Top>
      <section className={`${wrap} -mt-24 pb-20 sm:pb-28`}><ul className="relative grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{COMPARE.map((c) => <li key={c.slug}><Link href={`/compare/${c.slug}`} className="group flex h-full flex-col rounded-panel border border-line-2 bg-surface p-2.5 shadow-xs hover:border-line-3 hover:shadow-sm"><span className="overflow-hidden rounded-control"><img src={`/blog/${ART[c.slug]}-s.webp`} alt="" width={640} height={360} className="aspect-video w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]" /></span><span className="flex flex-1 flex-col p-3.5"><span className="font-display text-[27px] leading-[31px] tracking-[-0.025em] text-balance">{c.title}</span><span className="mt-2.5 text-[15px] leading-[23px] text-fg-2">{c.description}</span></span></Link></li>)}</ul></section>
      <Closing />
    </>
  );
}
