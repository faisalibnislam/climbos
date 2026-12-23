/* eslint-disable @next/next/no-img-element */
import Link from "next/link";
import type { ReactNode } from "react";
import { cx } from "../look";
import { Closing, wrap } from "../parts";
import { absolute, crumbs, Facts, organization } from "../seo";
import "./blog.css";
import { parse } from "./markdown";
import { card, post, POSTS, SKY, type Post } from "./posts";
import { Tile } from "./shelf";

/** One post or comparison: its title in its picture's sky, the text with its contents beside it, and what to read next. */
export function Article({ p, base, all, art, children }: { p: Post; base: string; all: string; art: string; children?: ReactNode }) {
  const { out, parts } = parse(p.body), path = `${base}/${p.slug}`, near = POSTS.filter((x) => x.topic === p.topic && x.slug !== p.slug && !p.next.includes(x.slug)), next = [...p.next.map(post), ...near.slice(0, Math.max(0, 3 - p.next.length))].filter(Boolean).slice(0, 3);
  return (
    <>
      <Facts data={[organization, crumbs([[all.replace(/^All /, "").replace(/^./, (c) => c.toUpperCase()), base], [p.title, path]]), { "@type": base === "/blog" ? "BlogPosting" : "Article", headline: p.title, description: p.description, datePublished: p.date, dateModified: p.date, image: absolute(art), mainEntityOfPage: absolute(path), author: { "@id": organization["@id"] }, publisher: { "@id": organization["@id"] } }]} />
      <article>
        <header className={cx("grain relative -mt-15 overflow-hidden", SKY[p.topic])}><div className={cx(wrap, "grid items-center gap-x-14 gap-y-10 pb-10 pt-26 sm:pt-30 lg:grid-cols-[minmax(0,1fr)_minmax(0,46%)] lg:pb-14")}>
          <div>
            <nav aria-label="Breadcrumb" className="text-[15px]"><Link href={base} className="rounded-tiny underline underline-offset-3">{all}</Link></nav>
            <h1 className="mt-5 max-w-[17ch] font-display text-[42px] leading-[44px] tracking-[-0.035em] text-balance sm:text-[60px] sm:leading-[62px]">{p.title}</h1>
            <p className="mt-5 max-w-[34rem] text-[18px] leading-7">{p.description}</p>
            <p className="mt-5 text-ui">By the climbOS team, <time dateTime={p.date}>{new Date(`${p.date}T12:00:00Z`).toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" })}</time>. {p.minutes} minutes to read.</p>
          </div>
          <img src={art} alt="" width={1200} height={675} fetchPriority="high" className="w-full rounded-panel shadow-md" />
        </div></header>
        <div className={`${wrap} grid grid-cols-[minmax(0,1fr)] gap-x-20 lg:grid-cols-[minmax(0,44rem)_1fr]`}>
          <div className="guide pb-24 pt-6">{out}</div>
          <nav aria-label="On this page" className="sticky top-24 hidden self-start pt-13 lg:block"><p className="text-ui font-medium">On this page</p><ul className="mt-3 space-y-2 border-l border-line-2 pl-4 text-ui">{parts.map(([id, name]) => <li key={id}><a href={`#${id}`} className="rounded-tiny text-fg-2 hover:text-fg">{name}</a></li>)}</ul></nav>
        </div>
      </article>
      {children}
      <section className={`${wrap} pb-20 sm:pb-28`}><h2 className="font-display text-[36px] leading-[38px] tracking-[-0.03em] sm:text-[52px] sm:leading-[54px]">Read next</h2><ul className="mt-9 grid gap-4 md:grid-cols-3">{next.map((x) => <li key={x.slug}><Tile p={card(x)} /></li>)}</ul></section>
      <Closing />
    </>
  );
}
