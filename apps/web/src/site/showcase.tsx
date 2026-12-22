"use client";
// The kinds of test, one at a time, each on the screen its visitors meet it on.
import { Tabs } from "@base-ui/react/tabs";
import Link from "next/link";
import { useState } from "react";
import { Thoughts, type SceneId } from "./thoughts";

const KINDS: { id: SceneId; name: string; say: string; to: string; more: string }[] = [
  { id: "inbox", name: "A newsletter", say: "It arrives in a full inbox, between a school notice and a bakery’s offer. People open it, or they don’t, and tell you why.", to: "/test/emails", more: "More about testing emails" },
  { id: "search-ad", name: "A search ad", say: "People search, see a page of ads and results, and pick one. You learn which headline they read and what they clicked instead.", to: "/test/ads-and-social", more: "More about testing ads and social posts" },
  { id: "social-post", name: "A social ad", say: "They scroll a feed. Yours goes by among photos of dinners and dogs, and some of them stop.", to: "/test/ads-and-social", more: "More about testing ads and social posts" },
  { id: "deck", name: "A pitch deck", say: "Readers flip through your slides, go back to one, squint at the small print and say when they lost interest.", to: "/test/documents", more: "More about testing documents" },
  { id: "app-listing", name: "An app listing", say: "Your app sits in a list of others for the same search. People tap the one that looks right.", to: "/test/listings-and-ai-answers", more: "More about testing listings" },
  { id: "ai-answer", name: "An AI answer", say: "Buyers ask an AI assistant for advice. You see whether it names you, what it says and whether they believe it.", to: "/test/listings-and-ai-answers", more: "More about testing AI answers" },
];
export function Showcase() {
  const [on, setOn] = useState<string>("inbox");
  return (
    <Tabs.Root value={on} onValueChange={(v) => setOn(String(v))}>
      <Tabs.List className="-mx-5 flex gap-1.5 overflow-x-auto px-5 pb-1 sm:mx-0 sm:flex-wrap sm:px-0">
        {KINDS.map((k) => <Tabs.Tab key={k.id} value={k.id} className="h-10 shrink-0 rounded-control px-4 text-[15px] font-medium text-fg-2 hover:bg-hover hover:text-fg data-[active]:bg-fg data-[active]:text-surface">{k.name}</Tabs.Tab>)}
      </Tabs.List>
      {KINDS.map((k) => (
        <Tabs.Panel key={k.id} value={k.id} className="rounded-panel">
          <div className="mt-6 flex flex-col gap-x-12 gap-y-3 md:flex-row md:items-end md:justify-between"><p className="max-w-[40rem] text-site-lede text-fg-2">{k.say}</p><Link href={k.to} className="shrink-0 rounded-tiny text-[15px] text-sage underline underline-offset-3 hover:text-fg">{k.more}</Link></div>
          <Thoughts id={k.id} className="mt-8" />
        </Tabs.Panel>
      ))}
    </Tabs.Root>
  );
}
