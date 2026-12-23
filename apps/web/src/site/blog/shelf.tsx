"use client";
/* eslint-disable @next/next/no-img-element */
// Every post on one page. The topics and the search only hide what doesn't match, so each link is always in the page.
import Link from "next/link";
import { useDeferredValue, useState } from "react";
import { Icon } from "@/ui/kit";
import { cx } from "../look";
import { TOPICS, topicName, type Card } from "./topics";

export const Tile = ({ p, big }: { p: Card; big?: boolean }) => (
  <Link href={`/blog/${p.slug}`} className={cx("group flex h-full flex-col rounded-panel border border-line-2 bg-surface p-2.5 shadow-xs hover:border-line-3 hover:shadow-sm", big && "lg:flex-row lg:gap-4 lg:p-3")}>
    <span className={cx("block overflow-hidden rounded-control", big && "lg:w-[58%] lg:shrink-0")}><img src={`/blog/${p.slug}${big ? "" : "-s"}.webp`} alt="" width={big ? 1200 : 640} height={big ? 675 : 360} loading={big ? undefined : "lazy"} className="aspect-video size-full object-cover transition-transform duration-500 group-hover:scale-[1.03]" /></span>
    <span className={cx("flex flex-1 flex-col p-3.5", big && "lg:justify-center lg:p-7")}>
      <span className="text-ui text-fg-2">{topicName(p.topic)}</span>
      <span className={cx("mt-2 font-display tracking-[-0.025em] text-balance", big ? "text-[34px] leading-[37px] lg:text-[48px] lg:leading-[50px]" : "text-[25px] leading-[29px]")}>{p.title}</span>
      <span className={cx("mt-2.5 text-[15px] leading-[23px] text-fg-2", big && "lg:text-[17px] lg:leading-[27px]")}>{p.description}</span>
      <span className={cx("mt-auto pt-4 text-ui text-fg-2", big && "lg:mt-0 lg:pt-6")}>{p.minutes} minutes to read</span>
    </span>
  </Link>
);
export function Shelf({ cards }: { cards: Card[] }) {
  const [topic, setTopic] = useState(""), [typed, setTyped] = useState(""), words = useDeferredValue(typed).toLowerCase().split(/\s+/).filter(Boolean);
  const shown = new Set(cards.filter((c) => (!topic || c.topic === topic) && words.every((w) => `${c.title} ${c.description} ${topicName(c.topic)}`.toLowerCase().includes(w))).map((c) => c.slug));
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {[["", "All"] as const, ...TOPICS].map(([id, name]) => <button key={id} type="button" aria-pressed={topic === id} onClick={() => setTopic(id)} className={cx("h-10 rounded-control border px-4 text-[15px] font-medium", topic === id ? "border-transparent bg-lime text-lime-ink" : "border-line-2 bg-surface text-fg-2 hover:border-line-3 hover:text-fg")}>{name}</button>)}
        <label className="relative ml-auto max-sm:ml-0 max-sm:w-full"><span className="sr-only">Search the articles</span><Icon name="magnifying-glass" size={13} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-fg-3" /><input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Search the articles" className="h-10 w-full rounded-control border border-line-2 bg-surface pl-9 pr-3 text-[15px] placeholder:text-fg-2 max-sm:text-[16px] sm:w-60 [&::-webkit-search-cancel-button]:hidden" /></label>
      </div>
      <p aria-live="polite" className="sr-only">{shown.size} articles</p>
      <ul className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{cards.map((c) => <li key={c.slug} hidden={!shown.has(c.slug)}><Tile p={c} /></li>)}</ul>
      {!shown.size && <p className="rounded-panel border border-line-2 bg-surface p-8 text-[17px]">No article mentions that. Try one word, or choose another topic.</p>}
    </>
  );
}
