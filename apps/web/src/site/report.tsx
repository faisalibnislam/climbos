"use client";
// The findings of the example report, coded. Each one opens the moment on the shop where it happened.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Grade, Tag } from "@/ui/kit";
import { cx } from "./look";
import { Note } from "./mock/people";
import { Shop, type ShopPage, type Spot } from "./mock/shop";

type Finding = { title: string; level: "Critical" | "High" | "Medium"; hit: number; page: ShopPage; spot: Spot; text: string; fix: string; effort: string; said: [string, string][] };
const FINDINGS: Finding[] = [
  { title: "The main button does nothing", level: "Critical", hit: 2, page: "home", spot: "find", text: "“Find my tea” is the largest button on the home page and nothing happens when it’s pressed. One visitor tried twice before moving on, and another left at once.", fix: "Link it to a short quiz, or replace it with a link to the list of teas until the quiz exists.", effort: "Small fix", said: [["Maya Thompson", "Nothing happened. Maybe I missed it"], ["Carlos Mendoza", "Button is broken. I have customers waiting"]] },
  { title: "The basket shows the wrong price", level: "Critical", hit: 1, page: "basket", spot: "tin", text: "A $19 tin appears in the basket as $14. The visitor who noticed stopped trusting the total and left.", fix: "Show the chosen tea’s name and its own price in the basket.", effort: "Medium fix", said: [["Priya Nair", "The basket says $14, the page said $19, and delivery is $9.50. I don’t trust this total"]] },
  { title: "Delivery is a surprise at the end", level: "High", hit: 3, page: "basket", spot: "delivery", text: "Nothing mentions delivery until the basket adds $9.50, about two thirds of the price of a tin. One visitor left over it.", fix: "Give the delivery price on the tea list and the home page, and consider free delivery from two tins.", effort: "Small fix", said: [["Maya Thompson", "Delivery is $9.50? On a $14 tin? No"], ["Ingrid Solberg", "Delivery is dear, but it’s a present"]] },
  { title: "Subscription terms are hard to read", level: "High", hit: 2, page: "subscribe", spot: "terms", text: "The 12-month renewal and cancelling by post are printed in small, very pale text. Both visitors who read them left without subscribing.", fix: "Put the terms beside the price in normal text, and let people cancel online.", effort: "Medium fix", said: [["Kwame Asante", "Cancel by post? Twelve months? That’s how they catch you"]] },
  { title: "Some teas are described in trade words", level: "Medium", hit: 1, page: "teas", spot: "words", text: "“Second flush kabusecha, umami-forward” meant little even to someone who drinks green tea every day.", fix: "Describe the taste first, as the Morning Lark card does, and keep the grade for the details.", effort: "Small fix", said: [["Priya Nair", "I drink green tea daily and I’m not sure what that tells me"]] },
];
const TONE = { Critical: "red", High: "amber", Medium: "gray" } as const, useBrowserLayout = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** The part of the shop a finding is about, on a phone, moved so the spot is in the middle. */
function Evidence({ page, spot }: { page: ShopPage; spot: Spot }) {
  const view = useRef<HTMLDivElement>(null), [up, setUp] = useState(0);
  useBrowserLayout(() => {
    const move = () => { const v = view.current!, s = v.firstElementChild!, t = s.querySelector(`[data-t="${spot}"]`); if (t) setUp(Math.max(0, Math.min(t.getBoundingClientRect().top - s.getBoundingClientRect().top - v.clientHeight * 0.55, s.scrollHeight - v.clientHeight))); };
    move();
    const o = new ResizeObserver(move);
    o.observe(view.current!);
    return () => o.disconnect();
  }, [page, spot]);
  return <div aria-hidden="true" className="handset shadow-md!"><div ref={view} className="mock phone relative h-[330px] bg-[#fffaf0] sm:h-[400px]"><div style={{ transform: `translateY(${-up}px)` }}><Shop page={page} hot={spot} /></div></div></div>;
}
export function Report({ className }: { className?: string }) {
  const [on, setOn] = useState(0), f = FINDINGS[on]!;
  return (
    <figure aria-label="Findings from the example report" className={cx("window overflow-hidden text-fg", className)}>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3 border-b border-line-2 p-5 sm:px-8 sm:py-6">
        <Grade letter="C" size={52} />
        <div className="min-w-0 flex-1 basis-[16rem]"><p className="font-display text-[22px] leading-7 sm:text-[26px] sm:leading-8">Everyone understood the shop, but almost everyone left before ordering</p><p className="mt-1 text-ui text-fg-2">Larkmoor Tea, 6 simulated visitors, 71 of 100</p></div>
      </div>
      <div className="lg:grid lg:grid-cols-[320px_1fr]">
        <div className="border-b border-line-2 bg-surface-2 p-3 lg:border-b-0 lg:border-r">
          <p className="px-3 pb-2 pt-1 text-ui text-fg-2">Five problems, worst first</p>
          <ul>{FINDINGS.map((x, n) => <li key={x.title}><button type="button" aria-pressed={n === on} onClick={() => setOn(n)} className={cx("w-full rounded-control px-3 py-3 text-left", n === on ? "bg-surface shadow-sm" : "hover:bg-hover")}><span className="block text-[15px] font-medium leading-5">{x.title}</span><span className="mt-2 flex items-center gap-2"><Tag text={x.level} tone={TONE[x.level]} /><span className="text-meta text-fg-2">{x.hit} of 6 visitors</span></span></button></li>)}</ul>
        </div>
        <div key={on} className="page-in grid gap-7 p-5 sm:grid-cols-[1fr_236px] sm:p-8">
          <div>
            <h3 className="font-display text-[27px] leading-8">{f.title}</h3><p className="mt-3 text-[15px] leading-6 text-fg-2">{f.text}</p>
            <div className="mt-5 rounded-card bg-lime-soft p-4"><p className="flex items-center justify-between gap-3 text-ui font-medium text-sage">How to fix it <span className="font-normal">{f.effort}</span></p><p className="mt-1.5 text-[15px] leading-6">{f.fix}</p></div>
            <div className="mt-5 grid gap-2.5">{f.said.map(([name, say]) => <Note key={say} name={name} say={say} className="border border-line-2 shadow-none!" />)}</div>
          </div>
          <div className="mx-auto w-full max-w-[236px]"><Evidence page={f.page} spot={f.spot} /></div>
        </div>
      </div>
    </figure>
  );
}
