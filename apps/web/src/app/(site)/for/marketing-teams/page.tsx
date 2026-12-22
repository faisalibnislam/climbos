import Link from "next/link";
import { big, Closing, Facets, lede, link, MadeUp, More, Questions, Top, wrap } from "@/site/parts";
import { asked, crumbs, Facts, meta } from "@/site/seo";
import { Thoughts, type SceneId } from "@/site/thoughts";

export const metadata = meta("/for/marketing-teams");
const ASKED = [
  ["Do I need the whole campaign to be ready?", "No. Test the ad on its own today and the page next week. A campaign test is for when you want to see the parts together."],
  ["Which is better, this or a split test?", "They answer different questions. Use climbOS before launch to fix what’s unclear and drop the weak versions. Use a split test after launch to learn which of the good ones real people prefer."],
  ["Can it test in other languages?", "Yes. If a page is a translation, people whose first language it is read it, and quote the lines that sound translated."],
  ["Can I bring in our real results?", "Yes. Type in the open rate, click rate or winner after the campaign. climbOS keeps it beside what the simulated people did, so you learn how far to trust it for your audience."],
] as const;
const STEPS: { id: SceneId; title: string; text: string }[] = [
  { id: "social-post", title: "They meet the ad", text: "It goes by in a feed. Some stop, some hide it, most scroll on. Only the people who tap see what comes next." },
  { id: "website", title: "They land on the page", text: "They remember what the ad promised and look for it. If the page talks about something else, they leave." },
  { id: "email", title: "They get the emails", text: "Those who would have signed up find your emails in their inbox over the next days, until they’ve had enough." },
];
export default function Teams() {
  return (
    <>
      <Facts data={[crumbs([["Marketing teams", "/for/marketing-teams"]]), asked(ASKED)]} />
      <Top title="Run the campaign once before anyone sees it"><p>The ad gets approved by one person, the page by another and the emails by a third. Your customers get all three. Send the same people through the whole thing and see where it comes apart.</p></Top>
      <div className="overflow-x-clip pb-10 pt-16 sm:pt-24">
        {STEPS.map((s, n) => <section key={s.id} className={`${wrap} pb-20 sm:pb-28`}><div className="mb-9 grid gap-x-16 gap-y-4 lg:grid-cols-2 lg:items-end"><h2 className={big}>{n + 1}. {s.title}</h2><p className={lede}>{s.text}</p></div><Thoughts id={s.id} first={n === 0} /></section>)}
        <div className={wrap}><MadeUp /></div>
      </div>
      <section className={`${wrap} grid gap-12 py-16 sm:py-24 lg:grid-cols-[360px_1fr] lg:gap-16`}>
        <div><h2 className={big}>Use it between campaigns too</h2><p className={`${lede} mt-5`}>Most tests take less time than the meeting about them.</p></div>
        <Facets items={[
          ["Settle an argument about wording", "Show the same people up to three versions. If the gap is small, the report says so and you can stop arguing."],
          ["Keep an eye on a competitor", "One small test of their public site each month, by the same people who test yours."],
          ["Check what AI says about you", <>Buyers ask an assistant for advice. <Link href="/test/listings-and-ai-answers" className={link}>See if it names you</Link>.</>],
          ["Keep your voice in one piece", "Give readers several of your texts. They say which one sounds as if somebody else wrote it."],
        ]} />
      </section>
      <Questions list={ASKED} />
      <More title="Read next" paths={["/test/ads-and-social", "/test/emails", "/guides/how-to-test-ad-copy"]} />
      <Closing title="Rehearse your next launch" />
    </>
  );
}
