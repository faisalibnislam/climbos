/* eslint-disable @next/next/no-img-element */
import { faceOf, faceUrl, personas } from "@climbos/engine";
import Link from "next/link";
import { big, Closing, Facets, lede, link, MadeUp, Questions, quiet, Start, wrap } from "@/site/parts";
import { job } from "@/site/look";
import { inGroup } from "@/site/pages";
import { Player } from "@/site/player";
import { prices } from "@/site/prices";
import { asked, Facts, meta, organization, software } from "@/site/seo";
import { Showcase } from "@/site/showcase";
import { openings } from "@/site/state";
import { Thoughts } from "@/site/thoughts";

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
      <section className="overflow-x-clip bg-[linear-gradient(180deg,var(--surface)_0%,var(--surface)_52%,var(--lime-soft)_52%,var(--lime-soft)_100%)] pb-14 pt-14 sm:pb-20 sm:pt-20">
        <div className={wrap}>
          <h1 className="max-w-[15ch] font-display text-site-hero text-balance">See where people give up, before real people do</h1>
          <div className="mt-7 grid gap-7 lg:grid-cols-[minmax(0,39rem)_auto] lg:items-end lg:justify-between">
            <p className={lede}>climbOS sends simulated visitors to your website, email or ad. They read, click, say what they’re thinking and leave when their patience runs out. You get a graded report with the fixes, worst first.</p>
            <Start />
          </div>
          <Thoughts id="website" first className="mt-12 sm:mt-14" />
          <MadeUp className="mt-6" />
        </div>
      </section>

      <section className="bg-shell py-20 sm:py-28">
        <div className={wrap}>
          <div className="mb-11 grid gap-x-16 gap-y-5 lg:grid-cols-2 lg:items-end"><h2 className={big}>Follow one visit from the first click to the last</h2><p className={lede}>Six people went looking for tea. Watch where Maya clicks twice, what Robert can’t read and the moment each of them decides to stay or go.</p></div>
          <Player />
        </div>
      </section>

      <section className="overflow-x-clip py-20 sm:py-28">
        <div className={wrap}>
          <h2 className={`${big} max-w-[20ch]`}>Test the email, the ad and the pitch deck too</h2>
          <div className="mt-9"><Showcase /></div>
          <MadeUp className="mt-6" />
        </div>
      </section>

      <section className="bg-shell py-20 sm:py-28">
        <div className={`${wrap} grid gap-12 lg:grid-cols-[360px_1fr] lg:gap-16`}>
          <div>
            <h2 className={big}>Each problem comes with the moment it happened</h2>
            <p className={`${lede} mt-5`}>You see who ran into it, the screen they were on, what they said and what to change. climbOS checks every finding against that evidence a second time before it lists it.</p>
            <dl className="mt-8 space-y-5 text-[15px] leading-6">
              {([["A grade you can trace", "It’s counted from what visitors did, and the report shows the sum behind it."], ["22 technical checks", "Speed, contrast, broken links, phone layout, search and security, measured without AI."], ["A task for your developer", "Copy a finding into your own tracker, or share the whole report with a link."]] as const).map(([t, d]) => <div key={t}><dt className="font-medium">{t}</dt><dd className="text-fg-2">{d}</dd></div>)}
            </dl>
          </div>
          <a href="/sample" className="self-start rounded-panel"><img src="/site/findings.webp" width={1970} height={1684} loading="lazy" alt="The findings page of a climbOS report. The first finding, marked critical, says the main button does nothing, with a picture of the button, the fix and two visitors’ words." className="h-auto w-full rounded-panel border border-line-2 shadow-lg" /></a>
        </div>
      </section>

      <section className="py-20 sm:py-28">
        <div className={wrap}>
          <div className="grid gap-x-16 gap-y-5 lg:grid-cols-2 lg:items-end">
            <h2 className={big}>Fifty people are ready to visit</h2>
            <p className={lede}>They differ in patience, attention, English, how well they handle technology and what they can see. Pick from them, or describe your own customers in a sentence. <Link href="/people" className={link}>Meet the people</Link></p>
          </div>
          <ul className="mt-12 grid grid-cols-5 gap-2.5 sm:grid-cols-10 sm:gap-4">
            {personas.map((p) => <li key={p.id}><img src={faceUrl(faceOf(p))} alt={`${p.name}, ${p.age}, ${job(p.occupation)}`} title={`${p.name}, ${p.age}, ${job(p.occupation)}`} width={128} height={128} loading="lazy" className="aspect-square h-auto w-full rounded-card bg-lime-soft object-cover" /></li>)}
          </ul>
          <p className="mt-5 text-ui text-fg-2">These faces are generated. None of them is a real person.</p>
        </div>
      </section>

      <section className="theme-dark bg-[#232e1e] py-20 text-fg sm:py-28">
        <div className={`${wrap} grid gap-14 lg:grid-cols-2`}>
          <div><h2 className={big}>They never press the last button</h2><p className={`${lede} mt-5 max-w-[32rem]`}>Visitors may fill in a form, but climbOS stops every send, purchase and sign-up before it leaves the browser. Nothing is ordered and nobody gets an email.</p></div>
          <div><h2 className={big}>They can’t tell you what will sell</h2><p className={`${lede} mt-5 max-w-[32rem]`}>They are good at finding what is confusing, broken or off-putting, and poor at predicting how many real people will buy. Every report says so, and lists the questions to put to real people.</p></div>
        </div>
      </section>

      <section className={`${wrap} grid gap-12 py-20 sm:py-28 lg:grid-cols-[360px_1fr] lg:gap-16`}>
        <div><h2 className={big}>Keep testing as things change</h2><p className={`${lede} mt-5`}>climbOS remembers every problem it found, and tells you when one is gone or back.</p></div>
        <Facets items={[
          ["Retest one problem", "Send back the visitors who ran into it, without paying for a whole new test."],
          ["Test on a schedule", "Every week, every month or when the page changes. You get an email if the grade drops."],
          ["Compare with a competitor", "The same people try both sites, and you see where each one does better."],
          ["Choose between versions", "Show the same people up to three versions of an ad, email or post. When the gap is small, the report says it’s too close."],
          ["Ask a visitor", "Open any visit, type a question and get an answer based on what that visitor saw."],
          ["Follow a whole campaign", <>The same people meet the ad, land on its page and get the emails. <Link href="/for/marketing-teams" className={link}>See how teams use it</Link></>],
        ]} />
      </section>

      <section className="bg-shell py-20 sm:py-28">
        <div className={wrap}>
          <h2 className={`${big} max-w-[18ch]`}>Made for people who answer for the result</h2>
          <ul className="mt-11 border-t border-line-3">
            {inGroup("for").map((p) => <li key={p.path} className="border-b border-line-3"><Link href={p.path} className="grid items-baseline gap-x-12 gap-y-2 py-8 hover:text-sage md:grid-cols-[320px_1fr]"><span className="font-display text-site-headline">{p.name}</span><span className="text-site-lede text-fg-2">{p.description}</span></Link></li>)}
          </ul>
        </div>
      </section>

      <section className={`${wrap} grid gap-12 pt-20 sm:pt-28 lg:grid-cols-2 lg:gap-16`}>
        <div><h2 className={big}>Pay for tests, when you test</h2><p className={`${lede} mt-5 max-w-[34rem]`}>There’s no subscription. Tests take credit as they run, and you see an estimate before you start.{!buying && " Credit isn’t on sale yet, because climbOS is still opening up."}</p><div className="mt-8"><Link href="/pricing" className={quiet}>See pricing</Link></div></div>
        <dl className="self-start border-t border-line-2">{sizes.map((s) => <div key={s.visitors} className="flex items-baseline justify-between gap-6 border-b border-line-2 py-4"><dt className="text-[17px]">{s.visitors} visitors to a website</dt><dd className="text-[17px] tabular-nums text-fg-2">about {s.credit}</dd></div>)}</dl>
      </section>

      <Questions list={ASKED} />
      <Closing />
    </>
  );
}
