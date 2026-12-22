import { PACKS } from "@climbos/cloud/money";
import { big, Closing, Facets, lede, More, Questions, Top, wrap } from "@/site/parts";
import { prices } from "@/site/prices";
import { asked, crumbs, Facts, meta } from "@/site/seo";
import { openings } from "@/site/state";

export const metadata = meta("/pricing");
const ASKED = [
  ["Is there a subscription?", "No. You add credit when you need it. A month without tests costs nothing."],
  ["Does credit run out of date?", "No."],
  ["Why is the price of a test an estimate?", "A visitor who leaves after two clicks takes less than one who reads twelve pages. The estimate is for a typical site. The report shows what the test really took."],
  ["What if it costs more than I expected?", "Every test has a limit, which you can change before you start. When it’s reached, the test pauses and asks you. It never goes past the limit by itself."],
  ["Do I pay for a test that fails?", "If it fails because of a fault of ours, write to us and we’ll return the credit it used."],
  ["What costs nothing extra?", "Team members, reports, sharing, your own branding, the API, and the checks that don’t use AI."],
] as const;
export default async function Pricing() {
  const [{ buying }, sizes] = await Promise.all([openings(), prices()]);
  return (
    <>
      <Facts data={[crumbs([["Pricing", "/pricing"]]), asked(ASKED)]} />
      <Top title="Pay for the tests you run"><p>There’s no subscription and no seat to pay for. Your team shares a balance, and each test takes credit from it as it runs.</p></Top>
      <section className={`${wrap} py-16 sm:py-24`}>
        <table className="w-full text-left">
          <caption className="pb-5 text-left font-display text-site-headline">What a website test is likely to cost</caption>
          <thead className="sr-only"><tr><th scope="col">Visitors</th><th scope="col">Good for</th><th scope="col">Credit</th></tr></thead>
          <tbody className="border-t border-line-3">{sizes.map((s) => <tr key={s.visitors} className="border-b border-line-2 align-baseline"><th scope="row" className="py-6 pr-6 font-display text-[24px] font-normal leading-8 sm:text-[32px] sm:leading-10">{s.visitors} visitors</th><td className="hidden py-6 pr-6 text-site-lede text-fg-2 sm:table-cell">{s.note}</td><td className="whitespace-nowrap py-6 text-right font-display text-[24px] leading-8 tabular-nums sm:text-[32px] sm:leading-10">about {s.credit}</td></tr>)}</tbody>
        </table>
        <p className="mt-5 max-w-[44rem] text-[15px] leading-6 text-fg-2">A long or slow site takes more. Emails, ads, documents and the other kinds have their own estimate, which you see before you start.</p>
      </section>
      <section className="grain bg-lime-soft py-20 sm:py-28">
        <div className={`${wrap} grid gap-x-16 gap-y-10 lg:grid-cols-2`}>
          <div><h2 className={big}>Credit comes in five sizes</h2><p className={`${lede} mt-5 max-w-[34rem]`}>One dollar of credit costs one dollar, whichever you pick. Sales tax is added at checkout where it applies.</p>{!buying && <p className="mt-5 text-[17px] font-medium leading-7">Credit isn’t on sale yet. We’ll open it once climbOS is ready for everyone.</p>}</div>
          <ul className="grid grid-cols-3 gap-2.5 self-end sm:grid-cols-5">{PACKS.map((p) => <li key={p} className="rounded-card bg-surface py-6 text-center font-display text-[28px] leading-9 tabular-nums">${p}</li>)}</ul>
        </div>
      </section>
      <section className={`${wrap} grid gap-12 pt-20 sm:pt-28 lg:grid-cols-[360px_1fr] lg:gap-16`}>
        <h2 className={big}>You decide what it can spend</h2>
        <Facets items={[["An estimate first", "You see what a test is likely to take before you press start."], ["A limit on every test", "When it’s reached, the test pauses. Someone who may spend decides whether to go on."], ["Unused credit comes back", "While a test runs, some credit is set aside. What isn’t used returns to your balance."], ["Roles", "Viewers can read reports but can’t spend. Members can start tests. Only the owner buys credit."]]} />
      </section>
      <Questions list={ASKED} />
      <More title="Read next" paths={["/questions", "/how-it-works", "/for/agencies"]} />
      <Closing />
    </>
  );
}
