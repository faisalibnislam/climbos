import Link from "next/link";
import { link, Start, wrap } from "@/site/parts";
import { Follow } from "@/site/follow";
import { cx } from "@/site/look";
import { meta } from "@/site/seo";
import report from "@/site/sample-report.json";

export const metadata = meta("/sample");

// Made by apps/runner/sample/make.ts, with the code that draws every shared report.
export default function Sample() {
  return (
    <>
      <div className={cx(wrap, "pt-9")}><p className="max-w-[78ch] text-[14px] leading-[22px] text-fg-2"><strong className="font-semibold text-fg">This is an example.</strong> Larkmoor Tea is a shop we made up. climbOS opened it in a real browser and measured it, but we scripted the six visitors and wrote the findings ourselves. <Link href="/how-it-works" className={link}>How a real test works</Link></p></div>
      <style dangerouslySetInnerHTML={{ __html: `${report.css}@media(min-width:1001px){.rp>.rp-page{max-width:84rem;padding-inline:32px;grid-template-columns:200px minmax(0,1fr)}.rp .rp-side{margin-left:-10px;margin-right:10px}}` }} />
      <div className="rp" dangerouslySetInnerHTML={{ __html: report.page }} /><Follow />
      <section className={cx(wrap, "pb-24 text-center")}><h2 className="mx-auto max-w-[18ch] font-display text-[36px] leading-[38px] tracking-[-0.03em] text-balance sm:text-[52px] sm:leading-[54px]">Get one for your own website</h2><div className="mt-7"><Start center sample={false} /></div></section>
    </>
  );
}
