import Link from "next/link";
import { big, Closing, Facets, lede, More, Questions, Top, wrap } from "@/site/parts";
import { arrived } from "@/site/coming";
import { Works } from "@/site/made/page";
import { page } from "@/site/pages";
import { LARGEST, lessOf, moreOf, packs, prices, SMALLEST, workPrices } from "@/site/prices";
import { asked, crumbs, Facts, meta } from "@/site/seo";
import { openings } from "@/site/state";

export const metadata = meta("/pricing");
const ASKED = [
  ["Is there a subscription?", "No. You buy a package of credits when you need one, and pay once. A month without tests costs nothing."],
  ["Do credits run out of date?", "No."],
  ["Why do the larger packages cost less per credit?", "The payment fee is a smaller part of a larger package, so more of it goes into credits. A credit does the same whichever package it came from."],
  ["Why is the price of a test an estimate?", "A visitor who leaves after two clicks takes less than one who reads twelve pages. The estimate is for a typical site. The report shows what the test really took."],
  ["What if it costs more than I expected?", "Every test has a limit, which you can change before you start. When it’s reached, the test pauses and asks you. It never goes past the limit by itself."],
  ["Do I pay for a test that fails?", "If it fails because of a fault of ours, write to us and we’ll return the credits it used."],
  ["What costs nothing extra?", "Team members, reports, sharing, your own branding, and the checks that don’t use AI."],
] as const;
export default async function Pricing() {
  const [{ buying }, sizes, packages] = await Promise.all([openings(), prices(), packs()]), ten = sizes[1]!, later = arrived(), works = later.length ? await workPrices() : {};
  return (
    <>
      <Facts data={[crumbs([["Pricing", "/pricing"]]), asked(ASKED)]} />
      <Top title="Pay for the tests you run"><p>A website test with 10 visitors costs about {ten.dollars}. There’s no subscription and no seat to pay for.</p></Top>
      <section className={`${wrap} py-16 sm:py-24`}>
        <table className="w-full text-left">
          <caption className="pb-5 text-left font-display text-site-headline">What a website test is likely to cost</caption>
          <thead className="sr-only"><tr><th scope="col">Visitors</th><th scope="col">Good for</th><th scope="col">Price</th></tr></thead>
          <tbody className="border-t border-line-3">{sizes.map((s) => <tr key={s.visitors} className="border-b border-line-2 align-baseline"><th scope="row" className="py-6 pr-6 font-display text-[24px] font-normal leading-8 sm:text-[32px] sm:leading-10">{s.visitors} visitors</th><td className="hidden py-6 pr-6 text-site-lede text-fg-2 sm:table-cell">{s.note}</td><td className="whitespace-nowrap py-6 text-right font-display text-[24px] leading-8 tabular-nums sm:text-[32px] sm:leading-10"><span className="mr-2 font-sans text-[15px] text-fg-2">about</span>{s.dollars}<span className="block font-sans text-[15px] leading-6 text-fg-2">{s.credits.toLocaleString("en-US")} credits</span></td></tr>)}</tbody>
        </table>
        <p className="mt-5 max-w-[44rem] text-[15px] leading-6 text-fg-2">These are the prices with the ${SMALLEST} package. {lessOf(packages) > 0 && `With the $${LARGEST} package, tests cost ${lessOf(packages)}% less${ten.least === ten.dollars ? "" : `: about ${ten.least} for 10 visitors`}. `}A long or slow site takes more. Emails, ads, documents and the other kinds have their own estimate, which you see before you start.</p>
        {later.length > 0 && <div className="mt-20"><h2 className="font-display text-site-headline">What the other tests are likely to cost</h2><div className="mt-9 space-y-14">{later.map((path) => <section key={path}><h3 className="mb-4 font-display text-site-title"><Link href={path} className="rounded-tiny hover:text-sage">{page(path).name}</Link></h3><Works all={packages} rows={works[path]!} /></section>)}</div></div>}
      </section>
      <section className="grain bg-lime-soft py-20 sm:py-28">
        <div className={`${wrap} grid gap-x-16 gap-y-10 lg:grid-cols-2`}>
          <div><h2 className={big}>Four packages, paid once</h2><p className={`${lede} mt-5 max-w-[34rem]`}>You buy credits for your team to share, and each test takes some as it runs. The larger the package, the more credits for each dollar. Sales tax is added at checkout where it applies.</p>{!buying && <p className="mt-5 text-[17px] font-medium leading-7">Credits aren’t on sale yet. We’ll open the shop once climbOS is ready for everyone.</p>}</div>
          <ul className="grid grid-cols-2 gap-2.5 self-end">{packages.map(({ price: p, credits: brings }) => {
            const tests = Math.floor(brings / (sizes[1]?.credits ?? 300)), more = moreOf(packages, p);
            return <li key={p} className="flex flex-col rounded-card bg-surface p-6"><span className="font-display text-[34px] leading-10 tabular-nums">${p}</span><span className="mt-1 text-[17px] leading-7 tabular-nums">{brings.toLocaleString("en-US")} credits</span><span className="mt-3 text-[15px] leading-6 text-fg-2">About {tests} tests with 10 visitors{more > 0 && `, ${more}% more per dollar`}</span></li>;
          })}</ul>
        </div>
      </section>
      <section className={`${wrap} grid gap-12 pt-20 sm:pt-28 lg:grid-cols-[360px_1fr] lg:gap-16`}>
        <h2 className={big}>You decide what it can use</h2>
        <Facets items={[["An estimate first", "You see what a test is likely to take before you press start."], ["A limit on every test", "When it’s reached, the test pauses. Someone who may spend decides whether to go on."], ["Unused credits come back", "While a test runs, some credits are set aside. What isn’t used returns to your balance."], ["Roles", "Viewers can read reports but can’t spend. Members can start tests. Only the owner buys credits."]]} />
      </section>
      <Questions list={ASKED} />
      <More title="Read next" paths={["/questions", "/how-it-works", "/for/agencies"]} />
      <Closing />
    </>
  );
}
