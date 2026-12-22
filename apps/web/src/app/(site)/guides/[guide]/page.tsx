import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Children, cloneElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { GUIDES } from "@/site/guides";
import { page, picture } from "@/site/pages";
import { Closing, lede, MadeUp, More, wrap } from "@/site/parts";
import { absolute, crumbs, Facts, meta, organization } from "@/site/seo";
import { Thoughts } from "@/site/thoughts";

type Heading = ReactElement<{ id?: string; children?: ReactNode }>;
/** Gives each heading an address, and lists them for the side of the page. */
function withContents(body: ReactNode) {
  const parts: [string, string][] = [], whole = isValidElement<{ children: ReactNode }>(body) ? body.props.children : body;
  const out = Children.map(whole, (c) => {
    if (!isValidElement(c) || c.type !== "h2") return c;
    const h = c as Heading, name = String(h.props.children), id = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    parts.push([id, name]);
    return cloneElement(h, { id });
  });
  return { out, parts };
}
type Props = { params: Promise<{ guide: string }> };
export const dynamicParams = false;
export const generateStaticParams = () => GUIDES.map((g) => ({ guide: g.path.split("/").pop()! }));
const find = async ({ params }: Props) => { const { guide } = await params; return GUIDES.find((g) => g.path === `/guides/${guide}`) ?? notFound(); };
export const generateMetadata = async (p: Props): Promise<Metadata> => meta((await find(p)).path);

export default async function GuidePage(p: Props) {
  const g = await find(p), about = page(g.path), { out, parts } = withContents(g.body);
  return (
    <>
      <Facts data={[organization, crumbs([["Guides", "/guides"], [about.name, g.path]]), { "@type": "Article", headline: g.h1, description: about.description, datePublished: g.date, dateModified: g.date, image: absolute(picture(g.path)), mainEntityOfPage: absolute(g.path), author: { "@id": organization["@id"] }, publisher: { "@id": organization["@id"] } }]} />
      <article>
        <header className="grain -mt-21 bg-lime pb-14 text-lime-ink sm:pb-20"><div className={`${wrap} pt-32 sm:pt-38`}>
          <nav aria-label="Breadcrumb" className="text-[15px]"><Link href="/guides" className="rounded-tiny underline underline-offset-3">All guides</Link></nav>
          <h1 className="mt-6 max-w-[20ch] font-display text-[46px] leading-[47px] tracking-[-0.035em] text-balance sm:text-[74px] sm:leading-[77px]">{g.h1}</h1>
          <p className={"mt-6 max-w-[42rem] text-[19px] leading-[29px]"}>{g.lede}</p>
          <p className="mt-5 text-ui">By the climbOS team, <time dateTime={g.date}>{new Date(`${g.date}T12:00:00Z`).toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" })}</time></p>
          {g.scene && <div className="mt-12"><Thoughts id={g.scene} first /><MadeUp className="mt-6" /></div>}
        </div></header>
        <div className={`${wrap} grid grid-cols-[minmax(0,1fr)] gap-x-20 lg:grid-cols-[minmax(0,44rem)_1fr]`}>
          <div className="guide pb-24">{out}</div>
          <nav aria-label="On this page" className="sticky top-24 hidden self-start pt-13 lg:block"><p className="text-ui font-medium">On this page</p><ul className="mt-3 space-y-2 border-l border-line-2 pl-4 text-ui">{parts.map(([id, name]) => <li key={id}><a href={`#${id}`} className="rounded-tiny text-fg-2 hover:text-fg">{name}</a></li>)}</ul></nav>
        </div>
      </article>
      <More title="Read next" paths={g.next} />
      <Closing />
    </>
  );
}
