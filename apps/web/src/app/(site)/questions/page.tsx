import Link from "next/link";
import { arrived, HEARD } from "@/site/coming";
import { Closing, link, Top, wrap } from "@/site/parts";
import { LARGEST, prices, SMALLEST } from "@/site/prices";
import { asked, crumbs, Facts, meta } from "@/site/seo";
import { openings } from "@/site/state";

export const metadata = meta("/questions");
const GROUPS: [string, string, [string, string][]][] = [
  ["accuracy", "How far to trust it", [
    ["How accurate are simulated visitors?", "They’re good at finding what is confusing, broken, missing or hard to read, because those things are on the screen. They’re poor at predicting how many real people will buy, click or sign up. We don’t publish an accuracy figure, because we haven’t yet measured one we’d stand behind."],
    ["How do I know a finding is real?", "Open it. Each one shows who ran into it, their words and the screen at that moment. climbOS also checks each finding against that evidence a second time before listing it."],
    ["Should I still talk to real customers?", "Yes. Every report ends with the questions that only they can answer."],
  ]],
  ["safety", "What happens on your site", [
    ["Can a visitor place an order or send a form?", "No. They may fill it in, but climbOS stops the final request before it leaves the browser. No such check is perfect, so don’t test a page where one wrong click would do real harm."],
    ["Can it test pages behind a login?", "Yes. You sign in yourself in a separate window, and climbOS keeps that sign-in encrypted for up to 90 days, for your tests only. Visitors can look around but not change the account."],
    ["Will it slow my site down?", "A test is a handful of people browsing at a normal pace, a few at a time."],
    ["May I test a competitor’s site?", "Reading public pages as any visitor would is fine where that site’s terms allow it. climbOS doesn’t get around logins, paywalls or bot checks."],
  ]],
  ["data", "Your data", [
    ["Who can see my reports?", "Your team. A report stays private until someone on your team makes a link to it, and they can turn the link off again."],
    ["Where does my data go?", "To the companies that run climbOS for us, all listed in the privacy policy: Convex, Fly.io, Vercel and Anthropic among them. We don’t sell it or use it for advertising."],
    ["Is it used to train AI?", "No. We don’t train models with it, and Anthropic’s commercial terms say it doesn’t either."],
    ["Can I delete everything?", "Yes. Delete a test or the whole team at any time. It disappears at once and is erased for good after 30 days."],
  ]],
  ["using", "Using it", [
    ["How long does a test take?", "Usually 10 to 40 minutes. A quick check with three visitors is faster. You can close the tab: the test goes on, and the report is there when you come back."],
    ["Can I use it from my own tools?", "Yes. There’s an API with webhooks, and you can connect climbOS to Claude or ChatGPT and ask for a test in your own words."],
    ["Can I send reports to clients under my own name?", "Yes, with your logo and color. Links open on your own domain once you add one, and start with climbos.app until then. The report still says its visitors were simulated."],
    ["Which languages does it work in?", "Visitors can read sites in other languages and think in their own first language. Reports are written in English and can be translated."],
  ]],
];
/** What people look for first, with today's prices. */
const costAt = (ten: { dollars: string; least: string }, fifty: { dollars: string }, buying: boolean): [string, string][] => [
  ["What does a test cost?", `A website test with 10 visitors costs about ${ten.dollars}, and one with 50 about ${fifty.dollars}. ${ten.least === ten.dollars ? "" : `With the $${LARGEST} package the same 10 visitors cost about ${ten.least}. `}Emails, ads and the other kinds have their own estimate, which you see before you start.`],
  ["Is there a subscription?", `No. You buy a package of credits, from $${SMALLEST}, and pay once. Your whole team uses the same credits, and they don’t run out of date.${buying ? "" : " Credits aren’t on sale yet. We’ll open the shop once climbOS is ready for everyone."}`],
  ["Can a test cost more than I expected?", "Not without asking you. Every test has a limit, and pauses when it reaches it."],
];
/** Said only while people can't sign up themselves. */
const INVITED: [string, string] = ["What happens after I request an invitation?", "We’re opening climbOS to a few teams at a time. We’ll write to you when there’s a place for you."];
/** Said only while developers may use the API. */
const API = "Can I use it from my own tools?";
export default async function All() {
  const [{ api, buying, signUp }, sizes] = await Promise.all([openings(), prices()]);
  const groups = [["cost", "What it costs", costAt(sizes[1]!, sizes.at(-1)!, buying)] as const, ...GROUPS.map(([id, name, list]) => [id, name, [...(id === "using" && !signUp ? [INVITED] : []), ...(id === "accuracy" && arrived().length ? [HEARD] : []), ...list.filter(([q]) => api || q !== API)]] as const)];
  return (
    <>
      <Facts data={[crumbs([["Questions", "/questions"]]), asked(groups.flatMap(([, , list]) => list))]} />
      <Top title="What people ask about climbOS" start={false}><p>If yours isn’t here, write to <a className={link} href="mailto:hello@climbos.app">hello@climbos.app</a>.</p></Top>
      <div className={`${wrap} pb-24 pt-8`}>
        {groups.map(([id, name, list]) => <section key={id} id={id} className="grid scroll-mt-20 gap-x-16 gap-y-8 border-t border-line-3 py-12 lg:grid-cols-[320px_1fr]"><h2 className="font-display text-site-headline">{name}</h2><dl className="space-y-9">{list.map(([q, a]) => <div key={q}><dt className="text-[18px] font-semibold leading-7">{q}</dt><dd className="mt-2 max-w-[44rem] text-[17px] leading-7 text-fg-2">{a}</dd></div>)}{id === "cost" && <div><dt className="sr-only">Where are all the prices?</dt><dd className="text-[17px] leading-7"><Link href="/pricing" className={link}>See all prices</Link></dd></div>}</dl></section>)}
        <p className="border-t border-line-2 pt-8 text-[17px] leading-7 text-fg-2">The full details are in the <Link href="/privacy" className={link}>privacy policy</Link> and the <Link href="/terms" className={link}>terms</Link>.</p>
      </div>
      <Closing />
    </>
  );
}
