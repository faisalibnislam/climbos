import { card, post, POSTS } from "@/site/blog/posts";
import { Shelf, Tile } from "@/site/blog/shelf";
import { Closing, Top, wrap } from "@/site/parts";
import { absolute, crumbs, Facts, meta } from "@/site/seo";

export const metadata = { ...meta("/blog"), alternates: { canonical: "/blog", types: { "application/rss+xml": "/blog/feed.xml" } } };
const FIRST = "cart-abandonment-reasons";
export default function Blog() {
  // One from each topic in turn, so the first rows show what the blog is about.
  const of = Map.groupBy(POSTS.filter((p) => p.slug !== FIRST), (p) => p.topic), rows = [...of.values()], cards = Array.from({ length: 12 }, (_, n) => rows.flatMap((r) => r[n] ?? [])).flat().map(card);
  return (
    <>
      <Facts data={[crumbs([["Blog", "/blog"]]), { "@type": "Blog", name: "The climbOS blog", url: absolute("/blog"), blogPost: POSTS.map((p) => ({ "@type": "BlogPosting", headline: p.title, url: absolute(`/blog/${p.slug}`), datePublished: p.date })) }]} />
      <Top title="What stops people, and what to do about it" start={false}><p>Articles on testing websites, shops, emails and ads. Every number has its source beside it.</p></Top>
      <section className={`${wrap} -mt-24 pb-20 sm:pb-28`}><div className="relative"><Tile p={card(post(FIRST))} big /></div><div className="mt-14"><Shelf cards={cards} /></div></section>
      <Closing />
    </>
  );
}
