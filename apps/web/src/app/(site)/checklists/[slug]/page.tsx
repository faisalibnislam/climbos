/* eslint-disable @next/next/no-img-element */
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { LISTS } from "@/site/blog/lists";
import { card, POSTS } from "@/site/blog/posts";
import { Tile } from "@/site/blog/shelf";
import { Ticks } from "@/site/blog/ticks";
import { Closing, wrap } from "@/site/parts";
import { crumbs, Facts, metaOf } from "@/site/seo";
import "@/site/blog/blog.css";

type Props = { params: Promise<{ slug: string }> };
export const dynamicParams = false;
export const generateStaticParams = () => LISTS.map(({ slug }) => ({ slug }));
const find = async ({ params }: Props) => { const { slug } = await params; return LISTS.find((l) => l.slug === slug) ?? notFound(); };
export async function generateMetadata(p: Props): Promise<Metadata> { const l = await find(p); return metaOf({ path: `/checklists/${l.slug}`, title: l.title, description: l.description }, `/blog/${l.art}.jpg`); }
export default async function Page(p: Props) {
  const l = await find(p), next = l.next.flatMap((n) => POSTS.find((x) => `/blog/${x.slug}` === n) ?? []);
  return (
    <>
      <Facts data={[crumbs([["Checklists", "/checklists"], [l.title, `/checklists/${l.slug}`]]), { "@type": "ItemList", name: l.title, itemListElement: l.groups.flatMap((g) => g.items).map((x, n) => ({ "@type": "ListItem", position: n + 1, name: x.check })) }]} />
      <header className="grain relative -mt-15 bg-lime text-lime-ink"><div className={`${wrap} grid items-center gap-x-14 gap-y-10 pb-12 pt-26 sm:pt-30 lg:grid-cols-[minmax(0,1fr)_minmax(0,40%)]`}>
        <div><nav aria-label="Breadcrumb" className="text-[15px]"><Link href="/checklists" className="rounded-tiny underline underline-offset-3">All checklists</Link></nav><h1 className="mt-5 max-w-[14ch] font-display text-[42px] leading-[44px] tracking-[-0.035em] text-balance sm:text-[64px] sm:leading-[66px]">{l.title}</h1><p className="mt-5 max-w-[36rem] text-[18px] leading-7">{l.lede}</p></div>
        <img src={`/blog/${l.art}.webp`} alt="" width={1200} height={675} className="noprint w-full rounded-panel shadow-md" />
      </div></header>
      <div className="mx-auto max-w-[56rem] px-5 pb-20 pt-10 sm:px-8 sm:pb-28"><Ticks id={l.slug} groups={l.groups} /></div>
      {next.length > 0 && <section className={`${wrap} noprint pb-20 sm:pb-28`}><h2 className="font-display text-[36px] leading-[38px] tracking-[-0.03em] sm:text-[52px] sm:leading-[54px]">Read more about it</h2><ul className="mt-9 grid gap-4 md:grid-cols-2">{next.map((x) => <li key={x.slug}><Tile p={card(x)} /></li>)}</ul></section>}
      <Closing />
    </>
  );
}
