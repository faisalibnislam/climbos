/* eslint-disable @next/next/no-img-element */
import Link from "next/link";
import { LISTS } from "@/site/blog/lists";
import { Closing, Top, wrap } from "@/site/parts";
import { crumbs, Facts, meta } from "@/site/seo";
export const metadata = meta("/checklists");
export default function Checklists() {
  return (
    <>
      <Facts data={[crumbs([["Checklists", "/checklists"]])]} />
      <Top title="Checklists to tick off or print" start={false}><p>Your ticks stay in your own browser. We don’t ask for an email address.</p></Top>
      <section className={`${wrap} -mt-24 pb-20 sm:pb-28`}><ul className="relative grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{LISTS.map((l) => <li key={l.slug}><Link href={`/checklists/${l.slug}`} className="group flex h-full flex-col rounded-panel border border-line-2 bg-surface p-2.5 shadow-xs hover:border-line-3 hover:shadow-sm"><span className="overflow-hidden rounded-control"><img src={`/blog/${l.art}-s.webp`} alt="" width={640} height={360} className="aspect-video w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]" /></span><span className="flex flex-1 flex-col p-3.5"><span className="font-display text-[27px] leading-[31px] tracking-[-0.025em]">{l.title}</span><span className="mt-2.5 text-[15px] leading-[23px] text-fg-2">{l.description}</span><span className="mt-auto pt-4 text-ui text-fg-2">{l.groups.reduce((n, g) => n + g.items.length, 0)} things to check</span></span></Link></li>)}</ul></section>
      <Closing />
    </>
  );
}
