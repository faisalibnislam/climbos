import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { card, post } from "@/site/blog/posts";
import { Tile } from "@/site/blog/shelf";
import { TOOLS } from "@/site/blog/toolbox";
import { page } from "@/site/pages";
import { Closing, wrap } from "@/site/parts";
import { absolute, crumbs, Facts, meta, organization } from "@/site/seo";

type Props = { params: Promise<{ slug: string }> };
export const dynamicParams = false;
export const generateStaticParams = () => TOOLS.map((t) => ({ slug: t.path.split("/").pop()! }));
const find = async ({ params }: Props) => { const { slug } = await params; return TOOLS.find((t) => t.path === `/tools/${slug}`) ?? notFound(); };
export const generateMetadata = async (p: Props): Promise<Metadata> => meta((await find(p)).path);
export default async function Page(p: Props) {
  const t = await find(p), about = page(t.path);
  return (
    <>
      <Facts data={[organization, crumbs([["Free tools", "/tools"], [about.name, t.path]]), { "@type": "WebApplication", name: about.title, description: about.description, url: absolute(t.path), applicationCategory: "UtilitiesApplication", operatingSystem: "Any", offers: { "@type": "Offer", price: 0, priceCurrency: "USD" }, publisher: { "@id": organization["@id"] } }]} />
      <header className="grain relative -mt-15 bg-lime pb-44 text-lime-ink"><div className={`${wrap} pt-26 sm:pt-30`}><nav aria-label="Breadcrumb" className="text-[15px]"><Link href="/tools" className="rounded-tiny underline underline-offset-3">All free tools</Link></nav><h1 className="mt-5 max-w-[18ch] font-display text-[42px] leading-[44px] tracking-[-0.035em] text-balance sm:text-[64px] sm:leading-[66px]">{t.title}</h1><p className="mt-5 max-w-[40rem] text-[18px] leading-7">{t.lede}</p></div></header>
      <div className={`${wrap} relative -mt-32`}>{t.tool}</div>
      <div className={wrap}><div className="guide max-w-[44rem] pb-20 pt-4">{t.about}</div></div>
      <section className={`${wrap} pb-20 sm:pb-28`}><h2 className="font-display text-[36px] leading-[38px] tracking-[-0.03em] sm:text-[52px] sm:leading-[54px]">Read more about it</h2><ul className="mt-9 grid gap-4 md:grid-cols-3">{t.next.map((s) => <li key={s}><Tile p={card(post(s))} /></li>)}</ul></section>
      <Closing />
    </>
  );
}
