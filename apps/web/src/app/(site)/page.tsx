import Link from "next/link";
import { card, post } from "@/site/blog/posts";
import { Tile } from "@/site/blog/shelf";
import { arrived, HEARD } from "@/site/coming";
import { Hill, Step } from "@/site/hill";
import { Hero } from "@/site/home/hero";
import { Prices } from "@/site/home/play";
import { After, Eyes, Head, Limits, Reading, Results, Steps, Teams, Words } from "@/site/home/sections";
import { Tests } from "@/site/home/tests";
import { pictures } from "@/site/made/page";
import type { Path } from "@/site/pages";
import { Closing, link, MadeUp, Questions, quiet, Start, wrap } from "@/site/parts";
import { Player } from "@/site/player";
import { dollarsOf, packs, prices, SMALLEST, workPrices } from "@/site/prices";
import { Report } from "@/site/report";
import { asked, Facts, meta, organization, software } from "@/site/seo";
import { btn } from "@/site/look";
import { openings } from "@/site/state";
import { Icon } from "@/ui/kit";

export const metadata = meta("/");
/** The questions, with what the usual test costs now. */
const askedAt = (dollars: string, more: boolean): (readonly [string, string])[] => [
  ["What does it cost?", `A website test with 10 visitors costs about ${dollars}, and less with a larger package. Packages start at $${SMALLEST}, and there’s no subscription. You see an estimate before you start, and the test pauses if it reaches the limit you set.`],
  ["Are the visitors real people?", `No. An AI plays each one, with an age, a job, habits, patience and sometimes poor eyesight. You can also add people who use a screen reader. ${more ? "On a website they use a real browser and see" : "They all use a real browser and see"} the same page your customers see.`],
  ...(more ? [HEARD] : []),
  ["Can they tell me how many people will buy?", "No, and every report says so. Simulated visitors are good at finding what is confusing, broken or off-putting. For how many people will buy, measure real ones."],
  ["Will they order something or fill my inbox?", "No. They can fill in a form, but climbOS stops every send, purchase and sign-up before it leaves the browser."],
  ["How long does a test take?", "Usually 10 to 40 minutes, depending on the number of visitors and the size of the site. You can close the tab and come back."],
];
/** One work from each page about a later kind, for the prices: what most people would bring. */
const ONE: Partial<Record<Path, number>> = { "/test/videos": 1, "/test/music-and-audio": 1, "/test/ideas-and-names": 1, "/test/jobs-and-career": 2, "/test/everyday": 1 };

export default async function Home() {
  const [{ buying }, sizes] = await Promise.all([openings(), prices()]), drawn = pictures(), later = arrived(), more = later.length > 0, ten = sizes[1]!, ASKED = askedAt(ten.dollars, more), packages = await packs(), works = more ? await workPrices() : {};
  return (
    <>
      <Facts data={[organization, software, asked(ASKED)]} />
      <section className="grain relative -mt-15 overflow-clip bg-lime text-lime-ink">
        <Hero>
          <div className={`${wrap} pt-21 text-center md:pt-26 min-[1100px]:max-[1279px]:pt-20! min-[1100px]:text-left`}>
            <h1 className="font-display text-[44px] leading-[46px] tracking-[-0.04em] text-balance md:text-[60px] md:leading-[63px] min-[1280px]:text-[68px] min-[1280px]:leading-[70px] min-[1440px]:text-[78px] min-[1440px]:leading-[80px] min-[1720px]:text-[96px] min-[1720px]:leading-[98px]">See where people give up,<br className="max-md:hidden" /> before real people do</h1>
            <p className="mx-auto mt-4 max-w-[31rem] text-[16px] min-[1100px]:max-w-[34rem] min-[1280px]:max-w-[37rem] leading-6 text-pretty md:mt-5 md:text-[18px] md:leading-7 min-[1100px]:mx-0">climbOS sends simulated visitors to your {more ? "website, email, video or song" : "website, email or ad"}. You see where they give up, why, and what to fix first.</p>
            <div className="mt-5 max-md:[&_a.h-11]:px-2.5 md:mt-7 min-[1100px]:max-[1279px]:mt-4! min-[1100px]:max-[1279px]:[&_form]:max-w-[420px] min-[1100px]:[&_div]:justify-start min-[1100px]:[&_form]:mx-0"><Start center onLime brief /><p className="mt-1.5 text-ui">A website test with 10 visitors costs about {ten.dollars}. <Link href="/pricing" className="whitespace-nowrap rounded-tiny underline underline-offset-3">See all prices</Link></p></div>
          </div>
        </Hero>
        <Step className="md:max-[1099px]:hidden" />
      </section>

      <section className={`${wrap} py-20 sm:py-28`}>
        <Head title="Put it in front of people today">There’s nobody to recruit and no traffic to wait for. A test usually takes 10 to 40 minutes.</Head>
        <div className="mt-14"><Steps more={more} /></div>
      </section>

      <section className={`${wrap} pb-20 sm:pb-32`}>
        {drawn ? <Head title="Test the email, the film and the novel too">Your email sits in a full inbox, your song in a playlist and your package on a shelf.</Head> : <Head title="Test the email, the ad and the pitch deck too">Your email sits in a full inbox, your ad in a feed and your app in a list of others.</Head>}
        <div className="mt-14"><Tests drawn={drawn} />{drawn && <MadeUp className="mt-6" all />}</div>
      </section>

      <section className="relative overflow-clip bg-ink py-20 text-white sm:py-28"><Hill tone="night" className="h-[1000px]! opacity-65 [mask-image:linear-gradient(#000_60%,transparent)]" />
        <div className={`${wrap} relative`}>
          <div className="mx-auto max-w-[48rem] text-center"><h2 className="huge"><Words>One shop, six visitors, five problems</Words></h2><p className="mx-auto mt-6 max-w-[34rem] text-[18px] leading-7 text-white/80">This is the example report. We made up the shop and gave it real faults to find.</p><Link href="/sample" className={`${btn} mt-7 bg-lime text-lime-ink hover:bg-lime-hover`}>Read the whole report<Icon name="arrow-right" size={12} /></Link></div>
          <div className="mt-14"><Results /></div>
        </div>
      </section>

      <section className={`${wrap} py-20 sm:py-32`}>
        <Head title="Follow one visit from the first click to the last">The ring around each face is that person’s patience. It shrinks with every dead button and surprise.</Head>
        <div className="mt-14"><Player /></div>
        <MadeUp className="mt-6" />
      </section>

      <section className="grain bg-lime-soft py-20 sm:py-32">
        <div className={wrap}>
          <Head title="See the moment each problem happened">Pick one to see the spot on the screen, who ran into it, what they said and what to change. climbOS checks every finding against that evidence a second time.</Head>
          <Report className="mt-14" />
        </div>
      </section>

      <section className={`${wrap} py-20 sm:py-32`}>
        <Head title="Nobody sees the page the way you do">Fifty ready-made people differ in patience, attention, English, eyesight and how well they handle technology. <Link href="/people" className={link}>Meet them</Link>, or write your own. Point at a picture, or touch it, to compare it with what you see.</Head>
        <div className="mt-14"><Eyes /></div>
      </section>

      <section className="grain-soft bg-shell py-20 sm:py-32"><div className={wrap}>
        <Head title="Keep testing as things change">climbOS remembers every problem it found, and tells you when one is gone or back.</Head>
        <div className="mt-14"><After battles={later.includes("/test/competitors")} /></div>
      </div></section>

      <section className={`${wrap} py-20 sm:py-32`}><Limits /></section>

      <section className={`${wrap} pb-20 sm:pb-32`}>
        <Head title="Who climbOS is for" />
        <div className="mt-14"><Teams /></div>
      </section>

      <section className={`${wrap} pb-20 sm:pb-32`}>
        <Prices sizes={sizes.map(({ visitors, credits, dollars }) => ({ visitors, credits, dollars }))}><h2 className="huge">Pay for tests, when you test</h2><p className="mt-6 max-w-[30rem] text-[18px] leading-7">There’s no subscription. You buy credits from ${SMALLEST}, and each test takes some as it runs. You see an estimate before you start.{!buying && " Credits aren’t on sale yet, because climbOS is still opening up."}</p><div className="mt-8"><Link href="/pricing" className={quiet}>See all prices</Link></div></Prices>
        {more && <div className="mt-12"><h3 className="font-display text-[32px] leading-9 tracking-[-0.025em]">Other tests, with 10 people</h3>
          <ul className="mt-6 grid gap-x-8 border-t border-line-3 lg:grid-cols-2">{later.map((path) => { const w = works[path]![ONE[path] ?? 0]!; return <li key={path} className="border-b border-line-2"><Link href={path} className="flex items-baseline justify-between gap-6 py-4 hover:text-sage"><span className="text-[17px] leading-6">{w.what}</span><span className="whitespace-nowrap text-ui text-fg-2">about <span className="font-display text-[24px] leading-7 text-fg tabular-nums">{dollarsOf(w.credits[0], packages)}</span></span></Link></li>; })}</ul></div>}
      </section>

      <section className={`${wrap} pb-10`}>
        <Head title="Find problems without us" className="mb-14" />
        <Reading />
        <div className="mt-14 flex flex-wrap items-end justify-between gap-x-10 gap-y-4"><h3 className="font-display text-[32px] leading-9 tracking-[-0.025em]">New on the blog</h3><Link href="/blog" className={link}>All 50 articles</Link></div>
        <ul className="mt-6 grid gap-4 md:grid-cols-3">{["cart-abandonment-reasons", "how-many-people-usability-test", "what-is-ai-user-testing"].map((s) => <li key={s}><Tile p={card(post(s))} /></li>)}</ul>
      </section>

      <Questions list={ASKED} />
      <Closing />
    </>
  );
}
