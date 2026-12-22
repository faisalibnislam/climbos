"use client";
// What you can test, picked the way the app asks: a tile with an icon for each, and below it the screen its visitors meet it on.
import { Tabs } from "@base-ui/react/tabs";
import Link from "next/link";
import { useState } from "react";
import { Icon, type IconName } from "@/ui/kit";
import { Thoughts, type SceneId } from "../thoughts";

const LIST: { id: SceneId; icon: IconName; name: string; note: string; say: string; to: string; more: string }[] = [
  { id: "inbox", icon: "envelope", name: "Emails", note: "Newsletters and cold emails", say: "Yours arrives in a full inbox, between a school notice and a bakery’s offer. People open it or they don’t, and tell you why.", to: "/test/emails", more: "Test an email" },
  { id: "social-post", icon: "thumbs-up", name: "Social ads and posts", note: "In a feed between other posts", say: "They scroll a feed. Yours goes by between other people’s posts, and some of them stop.", to: "/test/ads-and-social", more: "Test an ad" },
  { id: "search-ad", icon: "magnifying-glass", name: "Search ads", note: "On a page of results", say: "People search, see a page of results and pick one. You learn which headline they read and what they clicked instead.", to: "/test/ads-and-social", more: "Test a search ad" },
  { id: "deck", icon: "presentation-screen", name: "Decks and proposals", note: "Read page by page", say: "Readers flip through, go back to one page, squint at the small print and say where they lost interest.", to: "/test/documents", more: "Test a document" },
  { id: "app-listing", icon: "mobile-screen", name: "App listings", note: "Among apps for the same search", say: "Your app sits in a list of others for the same search. People tap the one that looks right.", to: "/test/listings-and-ai-answers", more: "Test a listing" },
  { id: "ai-answer", icon: "message-bot", name: "AI answers", note: "When buyers ask for advice", say: "Buyers ask an assistant for advice. You see whether it names you, what it says and whether they believe it.", to: "/test/listings-and-ai-answers", more: "Test an AI answer" },
];
export function Tests() {
  const [on, setOn] = useState<string>("inbox");
  return (
    <Tabs.Root value={on} onValueChange={(v) => setOn(String(v))}>
      <Tabs.List className="-mx-5 flex gap-2.5 overflow-x-auto px-5 pb-2 pt-1 sm:-mx-8 sm:px-8 lg:mx-0 lg:grid lg:grid-cols-3 lg:px-0">
        {LIST.map((k) => <Tabs.Tab key={k.id} value={k.id} className="group flex w-[260px] shrink-0 items-center gap-3.5 rounded-panel border border-line-2 bg-surface p-4 text-left hover:border-line-3 data-[active]:border-leaf data-[active]:bg-[#f7fdf0] data-[active]:shadow-[0_0_0_1px_var(--leaf)] lg:w-auto"><span className="grid size-11 shrink-0 place-items-center rounded-control bg-hover text-fg-2 group-data-[active]:bg-leaf group-data-[active]:text-white"><Icon name={k.icon} size={18} /></span><span><span className="block text-[16px] font-medium leading-5">{k.name}</span><span className="mt-0.5 block text-ui text-fg-2">{k.note}</span></span></Tabs.Tab>)}
      </Tabs.List>
      {LIST.map((k) => (
        <Tabs.Panel key={k.id} value={k.id} className="mt-4 rounded-panel"><Thoughts id={k.id} />
          <div className="mt-6 flex flex-col gap-x-12 gap-y-4 md:flex-row md:items-start md:justify-between"><p className="max-w-[44rem] text-[18px] leading-7 text-fg-2">{k.say}</p><Link href={k.to} className="inline-flex h-10 shrink-0 items-center gap-2 self-start rounded-control border border-line-2 bg-surface px-4 text-[15px] font-medium shadow-xs hover:border-line-3 hover:bg-surface-2">{k.more}<Icon name="arrow-right" size={12} /></Link></div>
        </Tabs.Panel>
      ))}
    </Tabs.Root>
  );
}
