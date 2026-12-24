/* eslint-disable @next/next/no-img-element */
import { faceOf, faceUrl, personas, title } from "@climbos/engine";
import { big, Closing, Facets, lede, More, Questions, Top, wrap } from "@/site/parts";
import { job } from "@/site/look";
import { asked, crumbs, Facts, meta } from "@/site/seo";

export const metadata = meta("/people");
const ASKED = [
  ["Are the photos of real people?", "No. The faces are generated, and so are the names and stories."],
  ["Do gender and income change what a visitor does?", "No. We leave both out of what the AI is told, so it can’t act out a stereotype. You can still see results by group in the report, where small groups are marked."],
  ["Can I use my own customer profiles?", "Yes. Write people one by one, describe a group and let climbOS write them, or edit any of the fifty. Your sets are shared with your team only."],
  ["Can the same people come back?", "Yes. Set up a panel, and they remember earlier visits in a line each. The report shows what changed for each person."],
] as const;
export default function People() {
  return (
    <>
      <Facts data={[crumbs([["The people", "/people"]]), asked(ASKED)]} />
      <Top title="Meet the fifty people who visit"><p>Some read every word. Some have a bus to catch. The order is always the same, so a test with ten visitors this month can be compared with ten next month.</p></Top>
      <section className={`${wrap} py-16 sm:py-24`}>
        <p className="font-display text-[20px] leading-[34px] sm:text-[25px] sm:leading-[42px]">
          {personas.map((p, n) => <span key={p.id}><span className="whitespace-nowrap"><img src={faceUrl(faceOf(p))} alt="" width={34} height={34} loading={n < 12 ? "eager" : "lazy"} className="mr-2 inline-block size-[30px] rounded-full bg-lime-soft object-cover align-[-8px] sm:size-[34px]" />{p.name}</span><span className="text-fg-2">, {p.age}, {job(p.occupation)}{p.need !== "none" && <em className="text-sage">, {title("need", p.need).toLowerCase()}</em>}</span>{n < personas.length - 1 && <span className="text-fg-3">; </span>}</span>)}
        </p>
        <p className="mt-6 text-ui text-fg-2">All of them are made up. The faces are generated.</p>
      </section>
      <section className="grain-soft bg-shell py-20 sm:py-28">
        <div className={`${wrap} grid gap-12 lg:grid-cols-[360px_1fr] lg:gap-16`}>
          <div><h2 className={big}>What makes them different</h2><p className={`${lede} mt-5`}>Ten sliders set how a person behaves. You can also change their age, job, language and access needs.</p></div>
          <Facets items={[["Patience", "How many surprises they put up with before they leave."], ["Attention", "Whether they read, skim or only look at pictures."], ["Technology", "From someone who builds apps to someone who asks a grandchild."], ["Trust", "Some believe a badge. Some look for the street address."], ["What they can see and do", "Low vision, color blindness, a shaky hand. You can add someone who uses a screen reader."], ["English", "Fluent, good enough, or slow going with idioms."]]} />
        </div>
      </section>
      <section className={`${wrap} grid gap-x-16 gap-y-10 py-20 sm:py-28 lg:grid-cols-2`}>
        <div><h2 className={big}>Or describe your own customers</h2><p className={`${lede} mt-5`}>One sentence is enough. climbOS writes the people, and you can change anything about them.</p></div>
        <figure className="self-end rounded-panel bg-lime-soft p-7 sm:p-9"><blockquote className="font-display text-[26px] leading-[35px] tracking-[-0.01em]">“Parents of small children in smaller towns, who order groceries on a phone late in the evening”</blockquote><figcaption className="mt-4 text-ui text-fg-2">An example of a description</figcaption></figure>
      </section>
      <section className="theme-dark grain bg-ink py-20 text-fg sm:py-28">
        <div className={`${wrap} grid gap-14 lg:grid-cols-2`}>
          <div><h2 className={big}>What they’re good for</h2><p className={`${lede} mt-5 max-w-[32rem]`}>Finding what is confusing, broken, missing, hard to read or hard to believe, within the hour, as often as you like.</p></div>
          <div><h2 className={big}>What they’re not</h2><p className={`${lede} mt-5 max-w-[32rem]`}>A replacement for your customers. One AI plays them all, so they’re more alike than real people, and they’ve never had a bad day with your company.</p></div>
        </div>
      </section>
      <Questions list={ASKED} />
      <More title="Read next" paths={["/guides/simulated-users-or-real-people", "/how-it-works", "/test/websites"]} />
      <Closing title="Send them to your site" />
    </>
  );
}
