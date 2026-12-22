"use client";
// What you can test: a list on the left, and the screen its visitors meet it on in a coloured frame on the right.
import Link from "next/link";
import { useState } from "react";
import { Icon } from "@/ui/kit";
import { cx } from "../look";
import { Note } from "../mock/people";
import { FIELDS } from "../mock/fields";
import { SCENES, Screen, type SceneId } from "../mock/screens";

const LIST: { id: SceneId; name: string; say: string; to: string; more: string; pin?: number }[] = [
  { id: "inbox", name: "Newsletters and cold emails", say: "Yours arrives in a full inbox, between a school notice and a bakery’s offer. People open it or they don’t, and tell you why.", to: "/test/emails", more: "Test an email" },
  { id: "social-post", name: "Social ads and posts", say: "They scroll a feed. Yours goes by between other people’s posts, and some of them stop.", to: "/test/ads-and-social", more: "Test an ad", pin: 1 },
  { id: "search-ad", name: "Search ads", say: "People search, see a page of results and pick one. You learn which headline they read and what they clicked instead.", to: "/test/ads-and-social", more: "Test a search ad" },
  { id: "deck", name: "Decks, proposals and one-pagers", say: "Readers flip through, go back to one page, squint at the small print and say where they lost interest.", to: "/test/documents", more: "Test a document" },
  { id: "app-listing", name: "App listings", say: "Your app sits in a list of others for the same search. People tap the one that looks right.", to: "/test/listings-and-ai-answers", more: "Test a listing" },
  { id: "ai-answer", name: "AI answers", say: "Buyers ask an assistant for advice. You see whether it names you, what it says and whether they believe it.", to: "/test/listings-and-ai-answers", more: "Test an AI answer" },
];
export function Tests() {
  const [on, setOn] = useState(0), t = LIST[on]!, { bar, pins } = SCENES[t.id], pin = pins[t.pin ?? 0]!;
  return (
    <div className="grid gap-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-16">
      <ul className="border-t border-ink/25">
        {LIST.map((x, n) => (
          <li key={x.id} className="border-b border-ink/25">
            <h3><button type="button" aria-expanded={n === on} aria-controls={`test-${x.id}`} onClick={() => setOn(n)} className="flex w-full items-center gap-4 py-5 text-left font-display text-[27px] leading-[31px] tracking-[-0.03em] hover:text-sage sm:text-[31px] sm:leading-9">{x.name}<Icon name="chevron-down" size={13} className={cx("ml-auto transition-transform duration-200", n === on && "rotate-180")} /></button></h3>
            <div id={`test-${x.id}`} hidden={n !== on} className="page-in pb-6"><p className="max-w-[30rem] text-[17px] leading-7 text-fg-2">{x.say}</p><Link href={x.to} className="mt-4 inline-flex items-center gap-2.5 text-[16px] font-medium underline underline-offset-4 hover:text-sage">{x.more}<Icon name="arrow-right" size={13} /></Link></div>
          </li>
        ))}
      </ul>
      <div className={cx("relative self-start overflow-hidden max-lg:order-first p-5 pb-7 transition-colors duration-500 sm:p-10 lg:sticky lg:top-24", FIELDS[t.id].field)}>
        <svg viewBox="0 0 600 640" preserveAspectRatio="none" aria-hidden="true" className="absolute inset-0 size-full">{FIELDS[t.id].shape}</svg>
        <figure key={t.id} aria-label={SCENES[t.id].alt} className="page-in relative mx-auto max-w-[540px]">
          <div aria-hidden="true" className="window h-[440px] overflow-hidden sm:h-[540px]"><div className="bar"><i /><i /><i /><span>{bar}</span></div><div className="mock fluid"><Screen id={t.id} mark={(w, words) => (w === pin.on ? <span className={cx("mark", pin.mood)}>{words}</span> : words)} /></div></div>
          <Note name={pin.who} say={pin.say} className="lifted relative ml-auto -mt-16 w-[290px] max-w-[92%] p-4!" />
        </figure>
      </div>
    </div>
  );
}
