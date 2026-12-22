import Link from "next/link";
import { GUIDES } from "@/site/guides";
import { Closing, Top, wrap } from "@/site/parts";
import { crumbs, Facts, meta } from "@/site/seo";

export const metadata = meta("/guides");
export default function Guides() {
  return (
    <>
      <Facts data={[crumbs([["Guides", "/guides"]])]} />
      <Top title="Guides you can use without us" start={false}><p>Checks you can do today with your own site, inbox and phone. Where climbOS can help we say so, and where it can’t we say that too.</p></Top>
      <section className={`${wrap} pb-24 pt-10`}><ul className="border-t border-line-2">{GUIDES.map((g) => <li key={g.path} className="border-b border-line-2"><Link href={g.path} className="grid gap-x-14 gap-y-3 py-10 hover:text-sage md:grid-cols-2"><h2 className="font-display text-[30px] leading-9 tracking-[-0.015em]">{g.h1}</h2><p className="text-site-lede text-fg-2">{g.lede}</p></Link></li>)}</ul></section>
      <Closing />
    </>
  );
}
