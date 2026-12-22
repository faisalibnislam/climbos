/* eslint-disable @next/next/no-img-element */
import { big, Closing, Facets, lede, MadeUp, More, Questions, Top, wrap } from "@/site/parts";
import { Player } from "@/site/player";
import { asked, crumbs, Facts, meta } from "@/site/seo";

export const metadata = meta("/how-it-works");
const ASKED = [
  ["What does it run on?", "Claude, an AI model made by Anthropic, plays the visitors and writes the report. The browser is a real one, running on our server."],
  ["Will two tests give the same result?", "Close, but not identical. People vary, and so do simulated ones. Use the same visitors both times if you want to compare, and look at problems that several of them hit."],
  ["Can I watch while it runs?", "You see how many visitors have finished, and each visit as it comes in. You can also close the tab: the test goes on, and the report is there when you come back."],
  ["What if a visitor does something odd?", "Every step is recorded with its screenshot, so you can open the visit and judge for yourself. If a finding is no use to you, mark it as not useful."],
] as const;
export default function How() {
  return (
    <>
      <Facts data={[crumbs([["How it works", "/how-it-works"]]), asked(ASKED)]} />
      <Top title="From a web address to a list of fixes"><p>You say what to test and who should visit. climbOS opens a real browser for each person, lets them get on with it and writes down what happened.</p></Top>
      <section className={`${wrap} pb-20 pt-12 sm:pb-28`}>
        <ol className="border-t border-line-2">
          {([
            ["You choose what and who", "Paste an address, or add an email, ad or file. Pick 5 to 50 visitors from the ready-made people, or describe your customers in a sentence. You see an estimate of the cost and set a limit."],
            ["Everyone gets a reason to be there", "climbOS reads your page and gives each person a situation: a birthday on Saturday, a boss who wants three quotes. Or you write the task yourself."],
            ["They use it, one step at a time", "A visitor looks at the screen, thinks, and does one thing: clicks, types, scrolls, goes back or leaves. A dead button or a surprise costs patience. When it’s gone, so are they."],
            ["They answer a few questions", "What was this page for? Did you trust it? What nearly made you leave? The answers come from what that visitor saw, and nothing else."],
            ["climbOS writes the report", "It groups what went wrong, picks a screenshot for each problem and suggests a fix. Then it goes over every finding again and drops the ones the evidence doesn’t support."],
            ["You fix, then ask again", "Send the same people back. The report shows what’s gone, what’s left and what’s new."],
          ] as const).map(([t, d], n) => <li key={t} className="grid gap-x-10 gap-y-3 border-b border-line-2 py-9 md:grid-cols-[56px_380px_1fr]"><span aria-hidden="true" className="font-display text-site-headline text-sage">{n + 1}</span><h2 className="font-display text-site-headline">{t}</h2><p className="text-site-lede text-fg-2">{d}</p></li>)}
        </ol>
      </section>
      <section className="bg-shell py-20 sm:py-28"><div className={wrap}><h2 className={`${big} mb-11 max-w-[20ch]`}>Watch six of them do it</h2><Player /><MadeUp className="mt-6" /></div></section>
      <section className={`${wrap} grid gap-12 py-20 sm:py-28 lg:grid-cols-[360px_1fr] lg:gap-16`}>
        <div><h2 className={big}>A grade you can check</h2><p className={`${lede} mt-5`}>No AI picks the number. It’s counted from what visitors did, and the report shows the sum.</p></div>
        <a href="/sample" className="self-start rounded-panel"><img src="/site/findings.webp" width={1970} height={1684} loading="lazy" alt="The findings page of the example report, with a dead button marked critical, its screenshot, the fix and two visitors’ words" className="h-auto w-full rounded-panel border border-line-2 shadow-lg" /></a>
      </section>
      <section className="theme-dark bg-[#232e1e] py-20 text-fg sm:py-28">
        <div className={`${wrap} grid gap-12 lg:grid-cols-[360px_1fr] lg:gap-16`}>
          <h2 className={big}>What visitors may not do</h2>
          <Facets items={[["Send, buy or sign up", "climbOS stops the request before it leaves the browser, and the report notes how far the visitor got."], ["Change your account", "If you let them visit signed in, they can look around, but anything that would change something is stopped."], ["Get past a guard", "They don’t solve bot checks or get around a paywall. If a site turns them away, they go."], ["Speak for real customers", "Every report says its visitors were simulated, also when it carries your own logo."]]} />
        </div>
      </section>
      <Questions list={ASKED} />
      <More title="Read next" paths={["/people", "/test", "/guides/simulated-users-or-real-people"]} />
      <Closing />
    </>
  );
}
