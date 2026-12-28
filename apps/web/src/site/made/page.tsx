// The page about one of the kinds that came later: how a test of it goes, a picture of its own, parts of a real report on something we made up, what it can't tell, and what it is likely to take.
import Link from "next/link";
import type { ReactNode } from "react";
import { arrived, isOpen } from "../coming";
import { page } from "../pages";
import { big, Closing, Facets, lede, link, More, Questions, Top, wrap } from "../parts";
import { dollarsOf, packs, type Packs, SMALLEST, workPrices } from "../prices";
import { asked, crumbs, Facts } from "../seo";
import { PEOPLE, type Row } from "./credits";
import { PICTURE } from "./pictures";
import { Sample, SampleStyle } from "./sample";
import type { Made } from "./words";

/** The drawn pictures by address, for the lists of all kinds, or null while none of these kinds can be tested. */
export function pictures(): Record<string, ReactNode> | null {
  const all = arrived();
  return all.length ? Object.fromEntries(all.map((p) => { const Picture = PICTURE[p as keyof typeof PICTURE]; return [p, <Picture key={p} />]; })) : null;
}
/** What tests of these works are likely to cost, with 10 and with 25 people. */
export const Works = ({ rows, all }: { rows: Row[]; /** What the packages bring. */ all: Packs }) => (
  <table className="w-full text-left">
    <caption className="sr-only">Likely prices</caption>
    <thead><tr className="align-bottom text-ui text-fg-2"><th scope="col" className="pb-3 font-normal"><span className="sr-only">What is tested</span></th>{PEOPLE.map((n) => <th key={n} scope="col" className="pb-3 pl-4 text-right font-normal sm:w-44">{n} people</th>)}</tr></thead>
    <tbody className="border-t border-line-3">{rows.map((r) => <tr key={r.what} className="border-b border-line-2 align-baseline"><th scope="row" className="py-5 font-display text-[20px] font-normal leading-7 sm:text-[26px] sm:leading-8">{r.what}</th>{r.credits.map((c, n) => <td key={PEOPLE[n]} className="whitespace-nowrap py-5 pl-4 text-right font-display text-[20px] leading-7 tabular-nums sm:text-[26px] sm:leading-8">{dollarsOf(c, all)}<span className="block font-sans text-[13px] leading-5 text-fg-2 max-[374px]:whitespace-normal sm:text-[15px] sm:leading-6">{c.toLocaleString("en-US")} credits</span></td>)}</tr>)}</tbody>
  </table>
);
export async function MadePage({ of: m }: { of: Made }) {
  const name = page(m.path).name, Picture = PICTURE[m.path as keyof typeof PICTURE], rows = (await workPrices())[m.path]!;
  return (
    <>
      <Facts data={[crumbs([["What you can test", "/test"], [name, m.path]]), asked(m.asked)]} />
      <SampleStyle />
      <Top title={m.h1} picture={<><Picture /><p className="mt-6 max-w-[44rem] text-ui text-[#3d4636]">{m.madeUp}</p></>}><p>{m.lede}</p></Top>

      <section className="grain-soft bg-shell py-20 sm:py-28">
        <div className={wrap}>
          <h2 className={`${big} max-w-[20ch]`}>What happens in a test</h2>
          <ol className="mt-12 grid gap-x-12 gap-y-10 md:grid-cols-3">{m.story.map((s, n) => <li key={s.title} className="border-t border-line-3 pt-5"><h3 className="font-display text-site-title">{n + 1}. {s.title}</h3><p className="mt-3 text-[16px] leading-[26px] text-fg-2">{s.text}</p></li>)}</ol>
        </div>
      </section>

      <section className={`${wrap} grid gap-12 py-20 sm:py-28 lg:grid-cols-[360px_1fr] lg:gap-16`}><h2 className={big}>{m.kinds.title}</h2><Facets items={m.kinds.list} /></section>

      <section className="grain bg-lime-soft py-20 sm:py-28">
        <div className={wrap}>
          <div className="grid gap-x-16 gap-y-5 lg:grid-cols-2 lg:items-end"><h2 className={big}>{m.report.title}</h2><p className={lede}>{m.report.text}</p></div>
          <div className="mt-11 grid gap-6">{m.shown.map((s) => <Sample key={s} which={s} />)}</div>
          <dl className="mt-14 border-t border-line-3">{m.learn.map(([t, d]) => <div key={t} className="grid gap-x-12 gap-y-1.5 border-b border-line-3 py-6 md:grid-cols-[360px_1fr]"><dt className="font-display text-site-title">{t}</dt><dd className="text-[17px] leading-7 text-fg-2">{d}</dd></div>)}</dl>
        </div>
      </section>

      <section className="theme-dark grain bg-ink py-20 text-fg"><div className={`${wrap} grid gap-x-16 gap-y-5 lg:grid-cols-2`}><h2 className={big}>{m.limit.title}</h2><p className={lede}>{m.limit.text}</p></div></section>

      <section className={`${wrap} grid gap-x-16 gap-y-9 pt-20 sm:pt-28 lg:grid-cols-[360px_1fr]`}>
        <div><h2 className={big}>What it’s likely to cost</h2><p className="mt-5 text-[16px] leading-[26px] text-fg-2">{m.takes}</p></div>
        <div>
          <Works rows={rows} all={await packs()} />
          <p className="mt-5 text-[15px] leading-6 text-fg-2">These are estimates with the ${SMALLEST} package, and larger packages cost less per test. You see the figure for your own test before you start, and it pauses at the limit you set. <Link href="/pricing" className={link}>See all prices</Link>. If you have an account already, <Link href="/app/new" className={link}>open New test</Link>.</p>
        </div>
      </section>

      <Questions list={m.asked} />
      <More title="Read next" paths={m.next.filter((p) => isOpen(page(p)))} />
      <Closing />
    </>
  );
}
