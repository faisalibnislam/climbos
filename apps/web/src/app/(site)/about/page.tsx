import Link from "next/link";
import { big, Closing, lede, link, More, Top, wrap } from "@/site/parts";
import { crumbs, Facts, meta, organization } from "@/site/seo";

export const metadata = meta("/about");
export default function About() {
  return (
    <>
      <Facts data={[organization, crumbs([["About", "/about"]])]} />
      <Top title="You can’t see your own website for the first time twice" start={false}><p>That’s the trouble with everything you make. You know where the button is, what the headline means and why the price is on page three. climbOS lends you people who don’t.</p></Top>
      <section className={`${wrap} grid gap-12 py-16 sm:py-24 lg:grid-cols-[360px_1fr] lg:gap-16`}>
        <h2 className={big}>Our rules</h2>
        <dl className="border-t border-line-2">
          {([
            ["We say they’re simulated", "On this site, in every report and in reports with someone else’s logo. A simulated person is never a customer, a review or a testimonial."],
            ["We don’t promise sales", "climbOS finds problems. It doesn’t forecast revenue, and it won’t show you a number that pretends to."],
            ["We leave no mess", "Visitors never buy, send or sign up. On a site that doesn’t want them, they leave."],
            ["We don’t play to stereotypes", "Gender and income are kept out of what the AI is told about a visitor."],
            ["We show our work", "Every finding has a screenshot, every grade has its sum, and every test says what it cost."],
          ] as const).map(([t, d]) => <div key={t} className="border-b border-line-2 py-7"><dt className="font-display text-site-title">{t}</dt><dd className="mt-2 text-[17px] leading-7 text-fg-2">{d}</dd></div>)}
        </dl>
      </section>
      <section className="grain-soft bg-shell py-20 sm:py-24"><div className={`${wrap} grid gap-x-16 gap-y-6 lg:grid-cols-2`}><h2 className={big}>Who we are</h2><div className={lede}><p>climbOS is made by Space Cherries LLC, a small software company in Alexandria, Virginia.</p><p className="mt-4">Write to <a className={link} href="mailto:hello@climbos.app">hello@climbos.app</a>, or by post to 5242 Elbetee Lane, Alexandria, VA 22312, United States. How we handle data is in the <Link href="/privacy" className={link}>privacy policy</Link>.</p></div></div></section>
      <div className="pt-20"><More title="Read next" paths={["/how-it-works", "/people", "/guides"]} /></div>
      <Closing />
    </>
  );
}
