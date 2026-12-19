/* eslint-disable @next/next/no-img-element */
import { DOLLAR, PACKS, charge } from "@climbos/cloud/money";
import { estimate, personas, title } from "@climbos/engine";
import Link from "next/link";
import { ButtonLink } from "@/ui/kit";
import { Player } from "@/site/player";

const wrap = "mx-auto w-full max-w-[72rem] px-5 sm:px-8", big = "font-display text-site-display text-balance", lede = "text-site-lede text-fg-2", link = "rounded-tiny text-sage underline underline-offset-2 hover:text-fg";
const start = "/sign-in?new=1";
const price = (visitors: number, model: string) => `$${(charge(estimate(visitors, model, "claude-opus-5-5") * DOLLAR) / DOLLAR).toFixed(2)}`;
const MODELS = [["Claude Opus 5.5", "claude-opus-5-5", "Notices the most. Used unless you change it"], ["Claude Sonnet 5.5", "claude-sonnet-5-5", "A good second look after a fix"], ["Claude Haiku 5.5", "claude-haiku-5-5", "Quick checks with many visitors"]] as const;

export default function Home() {
  return (
    <>
      <section className={`${wrap} pb-12 pt-12 sm:pt-20`}>
        <h1 className="max-w-[13ch] font-display text-site-hero">See why people leave your website</h1>
        <div className="mt-7 flex flex-col gap-8 lg:flex-row lg:items-end lg:justify-between">
          <p className={`${lede} max-w-[38rem]`}>climbOS sends simulated visitors to your site in a real browser. They read, click, say what they’re thinking and leave when their patience runs out. You get a graded report with the fixes, worst first.</p>
          <div className="flex shrink-0 flex-wrap gap-2"><ButtonLink href={start} kind="primary" size="large">Test your website</ButtonLink><a href="/sample" className="inline-flex h-10 items-center rounded-control border border-line-2 px-4 text-ui font-medium shadow-xs hover:border-line-3">Read an example report</a></div>
        </div>
      </section>

      <section aria-label="Six example visits" className="bg-[linear-gradient(180deg,var(--surface)_0%,var(--surface)_18%,var(--lime-soft)_18%,var(--lime-soft)_100%)] pb-16">
        <div className={wrap}>
          <Player />
          <p className="mt-5 max-w-[46rem] text-body text-fg-2">Larkmoor Tea is a shop we made up, and we wrote these six visitors’ lines ourselves. The screens, clicks and broken button are real: climbOS opened the shop and played the visits in its own browser. In your tests, Claude plays the visitors.</p>
        </div>
      </section>

      <section className={`${wrap} grid gap-12 py-24 lg:grid-cols-[340px_1fr] lg:gap-16`}>
        <div>
          <h2 className={big}>Each problem comes with the moment it happened</h2>
          <p className={`${lede} mt-5`}>You see who hit it, the screen they were on, what they said and what to change.</p>
          <dl className="mt-8 space-y-5 text-body">
            {([["Grades you can trace", "climbOS counts them from what visitors did, and shows the sum behind each one."], ["22 technical checks", "Speed, contrast, broken links, phone layout, search and security, measured without AI."], ["A comparison after you fix it", "Run the same people again and see which problems are gone."]] as const).map(([t, d]) => <div key={t}><dt className="font-medium">{t}</dt><dd className="text-fg-2">{d}</dd></div>)}
          </dl>
        </div>
        <img src="/site/findings.webp" width={1970} height={1684} loading="lazy" alt="The findings page of a climbOS report. The first finding, marked critical, says the main button does nothing, with a picture of the button, the fix and two visitors’ words." className="h-auto w-full self-start rounded-panel border border-line-2 shadow-lg" />
      </section>

      <section className="bg-shell py-24">
        <div className={wrap}>
          <h2 className={`${big} max-w-[20ch]`}>Fifty people are ready to visit</h2>
          <p className={`${lede} mt-5 max-w-[42rem]`}>They differ in patience, attention, English, how well they handle technology and what they can see. Pick from them, or describe your own customers in a sentence and climbOS writes the people.</p>
          <p className="mt-10 font-display text-[19px] leading-[31px] sm:text-[22px] sm:leading-[36px]">
            {personas.map((p, n) => <span key={p.id}><span>{p.name}</span><span className="text-fg-3">, {p.age}, {p.occupation}{p.need !== "none" && <em className="text-sage">, {title("need", p.need).toLowerCase()}</em>}</span>{n < personas.length - 1 && <span className="text-fg-3"> / </span>}</span>)}
          </p>
        </div>
      </section>

      <section className="theme-dark bg-[#232e1e] py-24 text-fg">
        <div className={`${wrap} grid gap-14 lg:grid-cols-2`}>
          <div><h2 className={big}>They never press the last button</h2><p className={`${lede} mt-5 max-w-[32rem]`}>Visitors may fill in a form, but climbOS stops every send, buy and sign-up before it leaves the browser. Nothing is ordered, nobody gets an email, and a signed-in account stays as it was.</p></div>
          <div><h2 className={big}>They can’t tell you what will sell</h2><p className={`${lede} mt-5 max-w-[32rem]`}>Simulated visitors are good at finding what is confusing, broken or off-putting. They are poor at predicting how many real people will buy. Every report says so, and lists the questions to put to real people.</p></div>
        </div>
      </section>

      <section id="mac" className={`${wrap} scroll-mt-6 py-24`}>
        <h2 className={`${big} max-w-[22ch]`}>Use it in the browser, on your Mac or from your own tools</h2>
        <div className="mt-12 grid gap-x-14 gap-y-12 lg:grid-cols-2">
          <div className="space-y-10">
            <div><h3 className="font-display text-site-title">On the web</h3><p className="mt-2 text-body text-fg-2">Start a test, close the tab and come back to the report. Share it with your team or send a link.</p></div>
            <div>
              <h3 className="font-display text-site-title">climbOS for Mac</h3>
              <p className="mt-2 text-body text-fg-2">Tests sites that only your Mac can open, such as localhost, and pages behind a sign-in. Claude and ChatGPT on your Mac can play the visitors through its local connection. Reports sync with the web.</p>
              <p className="mt-3 text-body"><a className={link} href="https://updates.climbos.app/climbOS-1.6.0-25.dmg">Download for Mac</a><span className="text-fg-2"> Apple Silicon, macOS 26 or later</span></p>
            </div>
            <div><h3 className="font-display text-site-title">API, webhooks and MCP</h3><p className="mt-2 text-body text-fg-2">Test every release, or put climbOS reports inside your own product. <Link className={link} href="/docs">Read the documentation</Link></p></div>
          </div>
          <pre tabIndex={0} aria-label="Example request" className="theme-dark self-start overflow-x-auto rounded-panel bg-[#171f13] p-6 font-mono text-[12.5px] leading-[21px] text-fg">{`curl https://climbos.app/api/v1/tests \\
  -H "Authorization: Bearer $CLIMBOS_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "url": "example.com",
    "mode": "task",
    "task": "Find out what delivery costs",
    "visitors": 10,
    "spend_limit_usd": 6
  }'

{
  "id": "3e0b…",
  "website": "example.com",
  "status": "waiting",
  "visitors": 10,
  "visitors_done": 0,
  "score": null
}`}</pre>
        </div>
      </section>

      <section className="bg-shell py-24">
        <div className={`${wrap} grid items-center gap-12 lg:grid-cols-2 lg:gap-16`}>
          <div>
            <h2 className={big}>Send reports under your own name</h2>
            <p className={`${lede} mt-5 max-w-[34rem]`}>Add your logo, color and company, and share reports on your own domain. climbOS isn’t mentioned in the pages, the PDF or the link. Your clients still see that the visitors were simulated.</p>
          </div>
          <figure className="overflow-hidden rounded-panel border border-line-2 bg-surface shadow-md" aria-label="An example of a report with another company’s branding">
            <div className="flex items-center gap-2 border-b border-line-2 bg-surface-2 px-4 py-2.5 text-meta text-fg-2">https://reports.northlight.example/k7Qd2…</div>
            <div className="p-7">
              <div className="flex items-center gap-2.5"><svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true"><circle cx="13" cy="13" r="13" fill="#243c8f" /><path d="M13 4l2.4 6.6L22 13l-6.6 2.4L13 22l-2.4-6.6L4 13l6.6-2.4z" fill="#fff" /></svg><span className="text-title">Northlight Studio</span></div>
              <p className="mt-6 text-page-title">Larkmoor Tea</p><p className="text-ui text-fg-2">6 simulated visitors</p>
              {[["Clarity", 92], ["Navigation", 83], ["Trust", 42]].map(([name, v]) => <div key={name} className="mt-3 flex items-center gap-3 text-ui"><span className="w-20">{name}</span><span className="h-1.5 flex-1 rounded-full bg-press"><span className="block h-full rounded-full bg-[#243c8f]" style={{ width: `${v}%` }} /></span><span className="w-6 text-right tabular-nums">{v}</span></div>)}
              <p className="mt-6 border-t border-line pt-4 text-meta text-fg-2">Northlight Studio · northlight.example</p>
            </div>
          </figure>
        </div>
      </section>

      <section id="pricing" className={`${wrap} scroll-mt-6 py-24`}>
        <div className="grid gap-12 lg:grid-cols-2 lg:gap-16">
          <div>
            <h2 className={big}>Buy credit, spend it on tests</h2>
            <p className={`${lede} mt-5 max-w-[34rem]`}>There’s no subscription. Each test takes credit for the AI it used: $1.00 of Claude use takes $1.50 of credit. Your team shares the balance.</p>
            <ul className="mt-8 flex flex-wrap gap-2">{PACKS.map((p) => <li key={p} className="rounded-control border border-line-2 px-5 py-3 text-title tabular-nums shadow-xs">${p}</li>)}</ul>
            <p className="mt-4 text-ui text-fg-2">Sales tax is added at checkout where it applies. Team members, the API and your own branding cost nothing extra.</p>
            <div className="mt-8"><ButtonLink href={start} kind="primary" size="large">Create an account</ButtonLink></div>
          </div>
          <div>
            <h3 className="text-title">What a test is likely to take</h3>
            <table className="mt-3 w-full text-left text-body">
              <thead><tr className="border-b border-line-2 text-ui text-fg-2"><th scope="col" className="py-2.5 font-normal">Visitors played by</th><th scope="col" className="w-24 py-2.5 text-right font-normal">5 visitors</th><th scope="col" className="w-24 py-2.5 text-right font-normal">10 visitors</th></tr></thead>
              <tbody>{MODELS.map(([name, id, note]) => <tr key={id} className="border-b border-line align-top"><th scope="row" className="py-3.5 pr-4 font-medium">{name}<span className="block text-ui font-normal text-fg-2">{note}</span></th><td className="py-3.5 text-right tabular-nums">{price(5, id)}</td><td className="py-3.5 text-right tabular-nums">{price(10, id)}</td></tr>)}</tbody>
            </table>
            <p className="mt-4 text-ui text-fg-2">These are estimates with Claude Opus 5.5 writing the report. A long or slow site takes more. Every test has a spending limit: when it’s reached, the test pauses and asks you.</p>
          </div>
        </div>
      </section>

      <section className="bg-[linear-gradient(180deg,var(--surface),var(--lime)_58%,#5f7f3a_80%,#171f13)] pb-40 pt-20 text-center">
        <div className={wrap}><h2 className={`mx-auto max-w-[16ch] ${big}`}>Find out what they’d say about yours</h2><div className="mt-8"><ButtonLink href={start} size="large">Test your website</ButtonLink></div></div>
      </section>
    </>
  );
}
