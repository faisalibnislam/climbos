/* eslint-disable @next/next/no-img-element */
import Link from "next/link";
import { TOOLS } from "@/site/blog/toolbox";
import { page } from "@/site/pages";
import { Closing, Top, wrap } from "@/site/parts";
import { crumbs, Facts, meta } from "@/site/seo";
export const metadata = meta("/tools");
export default function Tools() {
  return (
    <>
      <Facts data={[crumbs([["Free tools", "/tools"]])]} />
      <Top title="Four small tools, free" start={false}><p>They run in your browser. Nothing you type is sent to us.</p></Top>
      <section className={`${wrap} -mt-24 pb-20 sm:pb-28`}><ul className="relative grid gap-4 sm:grid-cols-2">{TOOLS.map((t) => { const p = page(t.path); return <li key={t.path}><Link href={t.path} className="group flex h-full flex-col rounded-panel border border-line-2 bg-surface p-2.5 shadow-xs hover:border-line-3 hover:shadow-sm"><span className="overflow-hidden rounded-control"><img src={`/blog/${t.art}.webp`} alt="" width={1200} height={675} className="aspect-[2/1] w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]" /></span><span className="p-4"><span className="font-display text-[32px] leading-9 tracking-[-0.03em]">{p.name}</span><span className="mt-2 block max-w-[52ch] text-[16px] leading-6 text-fg-2">{p.description}</span></span></Link></li>; })}</ul></section>
      <Closing />
    </>
  );
}
