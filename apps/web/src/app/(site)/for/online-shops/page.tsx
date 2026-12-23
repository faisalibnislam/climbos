import { big, Closing, Facets, lede, MadeUp, More, Questions, Top, wrap } from "@/site/parts";
import { Player } from "@/site/player";
import { asked, crumbs, Facts, meta } from "@/site/seo";

export const metadata = meta("/for/online-shops");
const ASKED = [
  ["Will test orders end up in my shop?", "No. climbOS stops the order before it leaves the browser. A visitor may leave a filled basket behind, as many shoppers do."],
  ["Does it work with my shop software?", "Yes, if your shop opens in a browser. Visitors use the public site, so there’s nothing to install or connect."],
  ["Can it test my discount or free delivery offer?", "It can show whether shoppers notice it, understand it and believe it. Whether it earns more money is a question for a live split test."],
  ["Can I test before a big sale?", "Yes, and it’s a good time to. Test the sale page a week ahead, fix what stops people, then run the same visitors again."],
] as const;
export default function Shops() {
  return (
    <>
      <Facts data={[crumbs([["Online shops", "/for/online-shops"]]), asked(ASKED)]} />
      <Top title="Follow a shopper from the first click to the last button"><p>Your numbers show that people left the basket. Simulated shoppers tell you why, for example that a $9.50 delivery charge appeared on the last page, and you see the screen they were on.</p></Top>
      <section className={`${wrap} py-16 sm:py-24`}><Player /><MadeUp className="mt-6" /></section>
      <section className="grain bg-lime-soft py-20 sm:py-28">
        <div className={wrap}>
          <h2 className={`${big} max-w-[20ch]`}>What shoppers trip over</h2>
          <dl className="mt-11 border-t border-line-3">
            {([
              ["The full price comes late", "Delivery, tax and fees that first show on the payment page. Shoppers say what they expected, and what they saw."],
              ["The product page skips the question", "Will it fit? When does it arrive? Can I send it back? People go looking for the answer and may not come back."],
              ["The checkout asks too much", "An account before the order, a phone number without a reason, a form that forgets what they typed."],
              ["The phone version hides things", "Buttons under a chat bubble, filters that cover the products, text too small to read at arm’s length."],
              ["Something doesn’t look safe", "No address, no returns page, reviews that all sound alike. Shoppers seldom tell you they had doubts, and your analytics won’t either."],
            ] as const).map(([t, d]) => <div key={t} className="grid gap-x-12 gap-y-1.5 border-b border-line-3 py-6 md:grid-cols-[400px_1fr]"><dt className="font-display text-site-title">{t}</dt><dd className="text-[17px] leading-7 text-fg-2">{d}</dd></div>)}
          </dl>
        </div>
      </section>
      <section className={`${wrap} grid gap-12 py-20 sm:py-28 lg:grid-cols-[360px_1fr] lg:gap-16`}>
        <div><h2 className={big}>Send the right shoppers</h2><p className={`${lede} mt-5`}>Give them an errand, a budget and a reason to hurry.</p></div>
        <Facets items={[["“Find a present under $20”", "Do your categories and filters get someone there, or do they give up and search?"], ["“What does delivery cost?”", "How many pages does the answer take, and does the shopper believe it?"], ["“Buy the one your friend has”", "Can people find one exact product from a half-remembered name?"], ["“Decide between two of them”", "Is there enough on the page to choose without opening ten tabs?"]]} />
      </section>
      <section className="theme-dark grain bg-ink py-20 text-fg sm:py-24"><div className={`${wrap} grid gap-x-16 gap-y-5 lg:grid-cols-2`}><h2 className={big}>We can’t promise you more sales</h2><p className={lede}>Removing what stops people is worth doing, but no simulation can say how many more will buy. Fix the problem, then watch your own numbers.</p></div></section>
      <Questions list={ASKED} />
      <More title="Read next" paths={["/guides/why-people-leave-your-website", "/test/websites", "/test/ads-and-social"]} />
      <Closing title="See your shop the way a stranger does" />
    </>
  );
}
