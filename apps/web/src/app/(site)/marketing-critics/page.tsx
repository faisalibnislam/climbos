/* eslint-disable @next/next/no-img-element */
import Link from "next/link";
import { CRITICS, criticOf, type CriticId } from "@climbos/engine";
import { Icon } from "@/ui/kit";
import { big, Closing, Facets, lede, link, More, Questions, Top, wrap } from "@/site/parts";
import { reviewPrice } from "@/site/prices";
import { asked, crumbs, Facts, meta } from "@/site/seo";

export const metadata = meta("/marketing-critics");
const ASKED = [
  ["Are the critics real people?", "No. An AI plays each of them, and their faces and names are made up. They stand for eight ways of looking at marketing, and for nobody who exists."],
  ["Will their advice raise my sales?", "Nobody can promise that, and they aren’t allowed to try. What you get is opinion with the reasons beside it. Check big decisions with real customers."],
  ["How is this different from asking a chatbot?", "A chatbot gives one answer, and it tends to agree with you. Here two to six specialists answer without seeing what the others said. Software then checks that every point quotes your own words or shows your own page. Points that don’t are thrown away."],
  ["What can they review?", "A web page, an email, an ad, a post or any other text, pictures of an ad or a post, or a question such as “Should we drop the price from $29 to $19?” A page can bring up to four more pages of the same website, and an ad or an email the page it leads to."],
  ["Can they compare me with competitors?", "Yes, with up to three. You give the addresses, and climbOS reads one page of each and leaves out websites that ask automated visitors to stay away. A critic who compares has to quote the rival’s own words, and software looks for them on that page. Without a rival’s page they don’t guess what others say."],
  ["Do they know my business?", "If you tell them. You can keep one page about what you sell, to whom and why, and climbOS can draft it from your website. They read it as your word and never as proof. Rules you keep, such as “We never discount”, go on it too, and the critics are told not to argue with them."],
  ["Can I answer back?", "Yes. Ask any of them about their review, for example what they would write instead. A question takes a few credits, and a review can have 30. The same rules hold for the answers."],
  ["Can I add a critic of my own?", "Yes, up to ten for a team. Give them a name, a field, a few questions they ask and what they believe, such as your support team’s view. They need proof like everybody else, and the names of well-known marketers are refused."],
  ["Can I share a review?", "Yes, with a link or as a PDF, and with your own logo on it. Your background notes stay private."],
] as const;

/** A shop we made up, and answers we wrote. */
const AD = "Discover premium teas for every moment. Shop now and save 15%.";
const Face = ({ id, size, className = "" }: { id: CriticId; size: number; className?: string }) => <img src={`/critics/${id}.webp`} alt="" width={size} height={size} className={`shrink-0 rounded-full ${className}`} />;
function Says({ id, children }: { id: CriticId; children: string }) {
  const c = criticOf(id)!;
  return <figure className="rounded-card border border-line-2 bg-surface p-4"><figcaption className="flex items-center gap-2.5"><Face id={id} size={36} /><span className="text-ui"><span className="block font-medium">{c.name}</span><span className="block text-fg-2">{c.title}</span></span></figcaption><blockquote className="mt-2.5 text-[15px] leading-6">{children}</blockquote></figure>;
}
const Example = () => (
  <div className="mx-auto max-w-[60rem] rounded-panel border border-line-2 bg-surface p-2.5 text-fg shadow-lg">
    <div className="grid gap-2.5 md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <div className="flex flex-col gap-2.5">
        <div className="rounded-card bg-surface-2 p-5"><p className="text-ui text-fg-2">The ad</p><p className="mt-1.5 font-display text-[22px] leading-7">{AD}</p></div>
        <div className="flex-1 rounded-card bg-lime-soft p-5"><p className="text-ui text-fg-2">Do this first</p><p className="mt-1.5 font-display text-[26px] leading-8 tracking-[-0.01em]">Say which tea it is, and who picked it</p><p className="mt-2.5 text-[15px] leading-6">Tess and Mara stopped at the same six words. Any tea shop could have written them.</p></div>
      </div>
      <div className="rounded-card bg-surface-2 p-5">
        <p className="text-ui text-fg-2">Where they disagree</p><p className="mt-1.5 font-display text-[22px] leading-7">Whether the discount belongs in the ad</p>
        <div className="mt-4 grid gap-2.5 sm:grid-cols-2">
          <Says id="response">“Save 15%” is the only reason to act in here. Put it first.</Says>
          <Says id="brand">Open with money off and people will remember the money off. The tea is gone by lunch.</Says>
        </div>
        <p className="mt-4 text-[15px] leading-6"><span className="font-medium">What would settle it:</span> run the two ads side by side for a week, and see which buyers come back without a code.</p>
      </div>
    </div>
  </div>
);

/** The tools that stand beside the critics in the app. Each example is one we made up. */
const TOOLS = [
  { name: "Customer voice", icon: "quote-left", what: "Paste reviews, survey answers or support messages. It says what people love, struggle with and doubt, and shows their own words for each.", from: "“Arrived in nine days. The tea is lovely, but nine days?”", to: "Three of 24 wrote about slow delivery. It’s the doubt that comes back most." },
  { name: "Copy desk", icon: "pen", what: "Paste an email, an ad or a page. You get changes to take or leave one by one, each with its reason. New words bring in no price, promise or figure that isn’t already yours.", from: "“We are excited to announce our new range of premium teas.”", to: "“Smoked black tea is back, from the same farm as last spring.”" },
  { name: "Search check", icon: "magnifying-glass", what: "Give it a website. It checks whether Google, Bing and AI assistants may read it, and which questions of buyers the pages leave open. Nobody can promise you a place in their answers, and it doesn’t.", from: "How long does delivery take?", to: "None of the five pages says it. Here’s a line to fill in and add." },
] as const;

export default async function MarketingCritics() {
  const price = await reviewPrice();
  return (
    <>
      <Facts data={[crumbs([["Marketing critics", "/marketing-critics"]]), asked(ASKED)]} />
      <Top title="Eight critics who won’t just agree with you" picture={<><Example /><p className="mt-4 text-center text-ui text-[#3d4636]">Larkmoor Tea is a shop we made up, and we wrote what these critics say.</p></>}><p>Give them a page, an ad, an email or a question. Each looks at it from their own field, and you find out what to change first.</p></Top>
      <section className={`${wrap} py-20 sm:py-28`}>
        <h2 className={big}>Who sits at the table</h2><p className={`${lede} mt-5 max-w-[42rem]`}>Four are suggested for what you bring, and one of them is likely to see it differently. You can swap them, from two up to six.</p>
        <ul className="mt-12 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {CRITICS.map((c) => <li key={c.id} className="flex flex-col rounded-panel border border-line-2 bg-surface p-6 shadow-xs"><Face id={c.id} size={72} /><h3 className="mt-4 font-display text-site-title">{c.name}</h3><p className="font-medium">{c.title}</p><p className="mt-3 text-[15px] leading-6 text-fg-2">{c.holds}</p></li>)}
        </ul>
        <p className="mt-6 text-ui text-fg-2">They are simulated. The names and faces are made up.</p>
      </section>
      <section className="grain-soft bg-shell py-20 sm:py-28">
        <div className={`${wrap} grid gap-12 lg:grid-cols-[360px_1fr] lg:gap-16`}>
          <div><h2 className={big}>Why you can check what they say</h2><p className={`${lede} mt-5`}>An AI will praise or fault anything with a straight face. So climbOS holds these critics to a few rules, and software enforces them.</p></div>
          <Facets items={[["They quote you", "Every point has your exact words beside it, or the part of the page it is about. If it has neither, you never see it."], ["They answer alone first", "No critic sees what another one wrote, so they can’t fall in line. Two who disagree then read each other once. Each stands by their view or changes their mind, and you see which."], ["They compare only with what they’ve read", "Add up to three rivals. A point about one of them shows that page’s own words beside yours. If they aren’t there, the point goes."], ["They name what works", "Each one also says what to keep. A rewrite that loses your best sentence isn’t an improvement."], ["They promise nothing", "No “this will lift sales by 20%”. An answer that forecasts results is sent back."], ["Somebody decides", "At the end one recommendation is written from all of them: what to do first, what comes after, and where they still disagree."], ["Old reviews stay put", "A review keeps the pages, the pictures, the text and the notes it was made from, so you can look back at why you changed something."]]} />
        </div>
      </section>
      <section className={`${wrap} grid gap-12 py-20 sm:py-28 lg:grid-cols-[360px_1fr] lg:gap-16`}>
        <div><h2 className={big}>What you do with it</h2><p className={`${lede} mt-5`}>Advice is easy to read and forget. So the review stays open until you’ve dealt with it.</p></div>
        <Facets items={[["Tick points off", "Mark each one Done, Later or Not for us. What is left waits on your home page, by project."], ["See how much work it is", "Beside each change stands an hour, a day or a week. It’s the critic’s guess, and it says so."], ["Bring in your team", "Comment on a point, mention somebody or hand it to them. A link you share shows none of that."], ["Review it again", "After your changes, a second review says what was fixed, what is still there and what is new. They’re told which points you called Not for us, so that those stay closed."]]} />
      </section>
      <section className="theme-dark grain bg-ink py-20 text-fg sm:py-28">
        <div className={`${wrap} grid gap-14 lg:grid-cols-2`}>
          <div><h2 className={big}>Ask critics what to change</h2><p className={`${lede} mt-5 max-w-[32rem]`}>They know marketing and they judge the work: the offer, the words, the price, the proof. Good before you publish, or when you’re torn between two ideas.</p></div>
          <div><h2 className={big}>Send visitors to see what happens</h2><p className={`${lede} mt-5 max-w-[32rem]`}>They play customers. They click, read, get lost and leave, and they don’t care about your strategy. climbOS keeps the two apart, so an expert’s opinion never passes for a customer’s.</p><p className="mt-5"><Link href="/how-it-works" className={link}>How a test with visitors works</Link></p></div>
        </div>
      </section>
      <section className={`${wrap} pt-20 sm:pt-28`}>
        <h2 className={big}>Three tools that work beside them</h2><p className={`${lede} mt-5 max-w-[42rem]`}>They come with the same account and credits. Hand a critic’s point to Copy desk, then send the new version to visitors.</p>
        <ul className="mt-12 grid gap-4 lg:grid-cols-3">
          {TOOLS.map((x) => <li key={x.name} className="flex flex-col rounded-panel border border-line-2 bg-surface p-6 shadow-xs"><span className="grid size-11 place-items-center rounded-control bg-lime-soft text-sage"><Icon name={x.icon} size={16} /></span><h3 className="mt-4 font-display text-site-title">{x.name}</h3><p className="mt-2 text-[15px] leading-6 text-fg-2">{x.what}</p><div className="mt-5 flex flex-1 flex-col justify-end gap-2"><p className="rounded-card bg-surface-2 p-4 text-[15px] leading-6">{x.from}</p><p className="rounded-card bg-lime-soft p-4 text-[15px] leading-6">{x.to}</p></div></li>)}
        </ul>
        <p className="mt-6 text-ui text-fg-2">We made these examples up.</p>
      </section>
      <section className={`${wrap} grid gap-x-16 gap-y-8 py-20 sm:py-28 lg:grid-cols-2`}>
        <h2 className={big}>About {price.dollars} for a page and four critics</h2>
        <div><p className={lede}>That’s around {price.credits} credits, out of the same package as your tests. It takes two or three minutes. Rivals, more pages and critics who answer each other take a little more of both. You see the price before you start, and you pay for what the review really took.</p><p className="mt-5"><Link href="/pricing" className={link}>See the packages</Link></p></div>
      </section>
      <Questions list={ASKED} />
      <More title="Read next" paths={["/how-it-works", "/for/marketing-teams", "/guides/how-to-test-ad-copy"]} />
      <Closing title="Hear what they’d say about yours" />
    </>
  );
}
