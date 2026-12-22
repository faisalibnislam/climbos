import { Reading } from "@/site/home/sections";
import { Closing, Top, wrap } from "@/site/parts";
import { crumbs, Facts, meta } from "@/site/seo";

export const metadata = meta("/guides");
export default function Guides() {
  return (
    <>
      <Facts data={[crumbs([["Guides", "/guides"]])]} />
      <Top title="Guides you can use without us" start={false}><p>Checks you can do today with your own site, inbox and phone. Where climbOS can help we say so, and where it can’t we say that too.</p></Top>
      <section className={`${wrap} py-20 sm:py-28`}><Reading /></section>
      <Closing />
    </>
  );
}
