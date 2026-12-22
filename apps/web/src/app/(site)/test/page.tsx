import Link from "next/link";
import { EVERYTHING } from "@/site/kinds";
import { inGroup, page } from "@/site/pages";
import { Closing, lede, link, MadeUp, Top, wrap } from "@/site/parts";
import { crumbs, Facts, meta } from "@/site/seo";
import { Showcase } from "@/site/showcase";

export const metadata = meta("/test");
export default function Everything() {
  return (
    <>
      <Facts data={[crumbs([[page("/test").name, "/test"]])]} />
      <Top title="If people will see it, you can test it first"><p>Every kind of test has its own screen, because nobody reads an ad the way they read a proposal. Your email sits in an inbox, your post in a feed, your app in a list of others.</p></Top>
      <section className="overflow-x-clip py-16 sm:py-24"><div className={wrap}><Showcase /><MadeUp className="mt-6" /></div></section>
      <section className="grain-soft bg-shell py-20 sm:py-28">
        <div className={wrap}>
          <h2 className="font-display text-[36px] leading-[38px] tracking-[-0.04em] sm:text-[52px] sm:leading-[54px]">The whole list</h2>
          <div className="mt-11 border-t border-line-3">
            {EVERYTHING.map((g) => (
              <div key={g.group} className="grid gap-x-12 gap-y-5 border-b border-line-3 py-9 md:grid-cols-[320px_1fr]">
                <h3 className="font-display text-site-headline">{g.group}</h3>
                <dl className="grid gap-x-10 gap-y-5 sm:grid-cols-2">{g.types.map(([name, note]) => <div key={name}><dt className="text-[17px] font-medium leading-6">{name}</dt><dd className="text-[15px] leading-6 text-fg-2">{note}</dd></div>)}</dl>
              </div>
            ))}
          </div>
          <p className={`${lede} mt-10 max-w-[44rem]`}>You can also send the same people through <Link href="/for/marketing-teams" className={link}>a whole campaign</Link>: the ad, then its page, then the emails.</p>
        </div>
      </section>
      <section className={`${wrap} py-20 sm:py-28`}>
        <h2 className="font-display text-[36px] leading-[38px] tracking-[-0.04em] sm:text-[52px] sm:leading-[54px]">Read about one of them</h2>
        <ul className="mt-9 border-t border-line-2">{inGroup("test").map((p) => <li key={p.path} className="border-b border-line-2"><Link href={p.path} className="grid gap-x-12 gap-y-1.5 py-7 hover:text-sage md:grid-cols-[320px_1fr]"><span className="font-display text-site-headline">{p.name}</span><span className="text-[17px] leading-7 text-fg-2">{p.description}</span></Link></li>)}</ul>
      </section>
      <Closing />
    </>
  );
}
