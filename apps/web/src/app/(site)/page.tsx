import Link from "next/link";
import { Hill, Step } from "@/site/hill";
import { Hero } from "@/site/home/hero";
import { After, Eyes, Head, Limits, Reading, Results, Steps, Teams } from "@/site/home/sections";
import { Tests } from "@/site/home/tests";
import { Closing, link, MadeUp, Questions, quiet, Start, wrap } from "@/site/parts";
import { Player } from "@/site/player";
import { prices } from "@/site/prices";
import { Report } from "@/site/report";
import { asked, Facts, meta, organization, software } from "@/site/seo";
import { openings } from "@/site/state";
import { Icon } from "@/ui/kit";

export const metadata = meta("/");
const ASKED = [
  ["Are the visitors real people?", "No. An AI plays each one, with an age, a job, habits, patience and sometimes poor eyesight or a screen reader. They use a real browser and see the same page your customers see."],
  ["Can they tell me how many people will buy?", "No, and every report says so. Simulated visitors are good at finding what is confusing, broken or off-putting. For how many people will buy, measure real ones."],
  ["Will they order something or fill my inbox?", "No. They can fill in a form, but climbOS stops every send, purchase and sign-up before it leaves the browser."],
  ["How long does a test take?", "Usually 10 to 40 minutes, depending on the number of visitors and the size of the site. You can close the tab and come back."],
  ["What does it cost?", "You pay per test, from a balance your team shares. You see an estimate before you start, and the test pauses if it reaches the limit you set."],
] as const;

export default async function Home() {
  const [{ buying }, sizes] = await Promise.all([openings(), prices()]);
  return (
    <>
      <Facts data={[organization, software, asked(ASKED)]} />
      <section className="grain relative -mt-21 bg-lime text-center text-lime-ink">
        <div className={`${wrap} relative z-10 pt-32 sm:pt-34`}>
          <h1 className="mx-auto font-display text-[48px] leading-[50px] tracking-[-0.04em] text-balance sm:text-[88px] sm:leading-[89px]">See where people give up,<br className="max-sm:hidden" /> before real people do</h1>
          <p className="mx-auto mt-6 max-w-[43rem] text-[18px] leading-7 text-pretty">climbOS sends simulated visitors to your website, email or ad. They say what they’re thinking and leave when their patience runs out. You get the fixes, worst first.</p>
          <div className="mt-8"><Start center onLime /></div>
        </div>
        <div className="md:-mt-3"><Hero /></div><Step />
      </section>

      <section className={`${wrap} py-20 sm:py-28`}>
        <Head title="Put it in front of people today">You don’t need to find anyone, book anyone or wait for traffic. A test usually takes 10 to 40 minutes.</Head>
        <div className="mt-14"><Steps /></div>
      </section>

      <section className={`${wrap} pb-20 sm:pb-32`}>
        <Head title="Test the email, the ad and the pitch deck too">Each one is shown where people would really meet it, next to whatever else is competing for their attention.</Head>
        <div className="mt-14"><Tests /></div>
      </section>

      <section className="relative overflow-hidden bg-ink py-20 text-white sm:py-28"><Hill tone="night" className="h-[1000px]! opacity-65 [mask-image:linear-gradient(#000_60%,transparent)]" />
        <div className={`${wrap} relative`}>
          <div className="mx-auto max-w-[48rem] text-center"><h2 className="huge">One shop, six visitors, five problems</h2><p className="mx-auto mt-6 max-w-[34rem] text-[18px] leading-7 text-white/80">This is the example report. We made up the shop and gave it real faults to find.</p><a href="/sample" className="mt-7 inline-flex h-11 items-center gap-2.5 rounded-control bg-lime px-5 text-[15px] font-medium text-lime-ink shadow-xs hover:bg-lime-hover active:scale-[0.97]">Read the whole report<Icon name="arrow-right" size={12} /></a></div>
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
          <Head title="Each problem comes with the moment it happened">Pick one to see the spot on the screen, who ran into it, what they said and what to change. climbOS checks every finding against that evidence a second time.</Head>
          <Report className="mt-14" />
        </div>
      </section>

      <section className={`${wrap} py-20 sm:py-32`}>
        <Head title="Nobody sees the page the way you do">Fifty ready-made people differ in patience, attention, English, eyesight and how well they handle technology. <Link href="/people" className={link}>Meet them</Link>, or write your own.</Head>
        <div className="mt-14"><Eyes /></div>
      </section>

      <section className="grain-soft bg-shell py-20 sm:py-32"><div className={wrap}>
        <Head title="Keep testing as things change">climbOS remembers every problem it found, and tells you when one is gone or back.</Head>
        <div className="mt-14"><After /></div>
      </div></section>

      <section className={`${wrap} py-20 sm:py-32`}><Limits /></section>

      <section className={`${wrap} pb-20 sm:pb-32`}>
        <Head title="Made for people who answer for the result" />
        <div className="mt-14"><Teams /></div>
      </section>

      <section className={`${wrap} pb-20 sm:pb-32`}>
        <div className="grid overflow-hidden rounded-panel border border-line-2 bg-surface shadow-xs lg:grid-cols-2">
          <div className="relative overflow-hidden p-7 pb-44 text-lime-ink sm:p-12 sm:pb-52"><Hill tone="lime" /><div className="relative"><h2 className="huge">Pay for tests, when you test</h2><p className="mt-6 max-w-[30rem] text-[18px] leading-7">There’s no subscription. Tests take credit as they run, and you see an estimate before you start.{!buying && " Credit isn’t on sale yet, because climbOS is still opening up."}</p><div className="mt-8"><Link href="/pricing" className={quiet}>See pricing</Link></div></div></div>
          <dl className="flex flex-col divide-y divide-line-2">{sizes.map((s) => <div key={s.visitors} className="flex flex-1 items-center justify-between gap-6 px-7 py-6 sm:px-10"><dt className="text-[17px]">{s.visitors} visitors to a website</dt><dd className="font-display text-[34px] leading-9 tracking-[-0.03em] tabular-nums"><span className="mr-2 font-sans text-[15px] tracking-normal text-fg-2">about</span>{s.credit}</dd></div>)}</dl>
        </div>
      </section>

      <section className={`${wrap} pb-10`}>
        <Head title="Learn to spot it yourself" className="mb-14" />
        <Reading />
      </section>

      <Questions list={ASKED} />
      <Closing />
    </>
  );
}
