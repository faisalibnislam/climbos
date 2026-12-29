"use client";
// What you can test, picked the way the app asks: a tile with an icon for each, and below it the screen its visitors meet it on.
// The tiles take turns while the section is on screen, until somebody picks one.
import { Tabs } from "@base-ui/react/tabs";
import { calm } from "@/lib/calm";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon, IconButton, type IconName } from "@/ui/kit";
import { btn, cx } from "../look";
import { Waiting } from "../made/stage";
import { Thoughts, type SceneId } from "../thoughts";

type Kind = { id: string; icon: IconName; name: string; note: string; say: string; to: string; more: string };
const FIRST: (Kind & { id: SceneId })[] = [
  { id: "inbox", icon: "envelope", name: "Emails", note: "Newsletters and cold emails", say: "Yours arrives in a full inbox, between a school notice and a bakery’s offer. People open it or they don’t, and tell you why.", to: "/test/emails", more: "Test an email" },
  { id: "social-post", icon: "thumbs-up", name: "Social ads and posts", note: "In a feed between other posts", say: "They scroll a feed. Yours goes by between other people’s posts, and some of them stop.", to: "/test/ads-and-social", more: "Test an ad" },
  { id: "search-ad", icon: "magnifying-glass", name: "Search ads", note: "On a page of results", say: "People search, see a page of results and pick one. You learn which headline they read and what they clicked instead.", to: "/test/ads-and-social", more: "Test a search ad" },
  { id: "deck", icon: "presentation-screen", name: "Decks and proposals", note: "Read page by page", say: "Readers flip through, go back to one page, squint at the small print and say where they lost interest.", to: "/test/documents", more: "Test a document" },
  { id: "app-listing", icon: "mobile-screen", name: "App listings", note: "Among apps for the same search", say: "Your app sits in a list of others for the same search. People tap the one that looks right.", to: "/test/listings-and-ai-answers", more: "Test a listing" },
  { id: "ai-answer", icon: "message-bot", name: "AI answers", note: "When buyers ask for advice", say: "Buyers ask an assistant for advice. You see whether it names you, what it says and whether they believe it.", to: "/test/listings-and-ai-answers", more: "Test an AI answer" },
];
/** The kinds that came later, each with a picture of its own. They take turns with five of the older screens, so there are twelve tiles: rows of four, or of three. */
const LATER: Kind[] = [
  { id: "/test/videos", icon: "film", name: "Videos", note: "Films, shorts and YouTube links", say: "Viewers go through your video a few seconds at a time and leave when they would. You see the second, and what was on the screen.", to: "/test/videos", more: "Test a video" },
  { id: "/test/music-and-audio", icon: "music", name: "Music and audio", note: "Songs, podcasts, audio ads", say: "Your song comes on in a playlist, and listeners skip it when they’ve had enough. They read a description of the sound, so the mix isn’t judged.", to: "/test/music-and-audio", more: "Test a recording" },
  { id: "/test/writing", icon: "book-open", name: "Books and articles", note: "Novels, stories, scripts", say: "Readers go chapter by chapter for as long as they want to. Every bookmark is a place where somebody stopped.", to: "/test/writing", more: "Test your writing" },
  { id: "/test/ideas-and-names", icon: "circle-dollar", name: "Ideas and packages", note: "Prices, names and logos too", say: "Shoppers say what they saw first, what they picked up and what they took. Taking nothing is a normal answer.", to: "/test/ideas-and-names", more: "Test an idea" },
  { id: "/test/competitors", icon: "building", name: "Competitor Battle", note: "Yours against up to five others", say: "Buyers with a goal, a budget and a deadline visit your website and your competitors’, and go with one of them or none.", to: "/test/competitors", more: "Set up a battle" },
  { id: "/test/jobs-and-career", icon: "user", name: "CVs and applications", note: "Portfolios too", say: "People who hire hold your CV against the job ad and say whether they’d ask you to talk. They can’t tell you who gets the job.", to: "/test/jobs-and-career", more: "Test a CV" },
  { id: "/test/everyday", icon: "message", name: "Speeches and messages", note: "Toasts, apologies, fundraisers", say: "Guests hear your toast once, from the first word to the last. You see who was still listening at each part and what lost the others.", to: "/test/everyday", more: "Test a speech" },
];
const TWELVE: SceneId[] = ["inbox", "social-post", "deck", "app-listing", "ai-answer"];
/** `drawn` has the pictures of the later kinds, by address, once those can be tested. */
export function Tests({ drawn }: { drawn?: Record<string, ReactNode> | null }) {
  const LIST: Kind[] = drawn ? [...FIRST.filter((k) => TWELVE.includes(k.id)), ...LATER.filter((k) => drawn[k.id])] : FIRST;
  const [on, setOn] = useState("inbox"), [playing, setPlaying] = useState(false), [held, setHeld] = useState(false), [seen, setSeen] = useState(false), box = useRef<HTMLDivElement>(null), row = useRef<HTMLDivElement>(null);
  const at = LIST.findIndex((k) => k.id === on);
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: no-preference)").matches) setPlaying(true);
    const o = new IntersectionObserver(([e]) => setSeen(e!.isIntersecting), { rootMargin: "-30% 0px" }); o.observe(box.current!); return () => o.disconnect();
  }, []);
  // On a phone the tiles are in a row that scrolls. Moving only that row keeps the page where it is.
  useEffect(() => { const r = row.current!, t = r.children[at] as HTMLElement | undefined; if (t && r.scrollWidth > r.clientWidth) r.scrollTo({ left: t.offsetLeft - r.offsetLeft - 20, behavior: calm() ? "auto" : "smooth" }); }, [at]);
  return (
    <Tabs.Root ref={box} value={on} onValueChange={(v) => { setPlaying(false); setOn(v as string); }}>
      <Tabs.List ref={row} onPointerEnter={(e) => { if (e.pointerType === "mouse") setHeld(true); }} onPointerLeave={() => setHeld(false)} className={cx("-mx-5 flex gap-2.5 overflow-x-auto px-5 pb-2 pt-1 sm:-mx-8 sm:px-8 lg:mx-0 lg:grid lg:grid-cols-3 lg:px-0", LIST.length > 9 && "xl:grid-cols-4")}>
        {LIST.map((k) => <Tabs.Tab key={k.id} value={k.id} className="group relative flex w-[260px] shrink-0 items-center gap-3.5 overflow-hidden rounded-panel border border-line-2 bg-surface p-4 text-left hover:border-line-3 data-[active]:border-leaf data-[active]:bg-[#f7fdf0] data-[active]:shadow-[0_0_0_1px_var(--leaf)] lg:w-auto"><span className="grid size-11 shrink-0 place-items-center rounded-control bg-hover text-fg-2 group-data-[active]:bg-leaf group-data-[active]:text-white"><Icon name={k.icon} size={18} /></span><span><span className="block text-[16px] font-medium leading-5">{k.name}</span><span className="mt-0.5 block text-ui text-fg-2">{k.note}</span></span>
          {playing && k.id === on && <span aria-hidden="true" data-held={held || !seen} onAnimationEnd={() => setOn(LIST[(at + 1) % LIST.length]!.id)} className="turn absolute inset-x-0 bottom-0 h-[3px] origin-left bg-leaf" />}</Tabs.Tab>)}
      </Tabs.List>
      {/* All of them share one place, as tall as the tallest, so the page below never jumps. */}
      <div className="mt-4 grid">{LIST.map((k) => (
        <Tabs.Panel key={k.id} value={k.id} keepMounted hidden={false} aria-hidden={k.id !== on || undefined} className={cx("col-start-1 row-start-1 flex min-w-0 flex-col rounded-panel transition-opacity duration-300", k.id === on ? "opacity-100" : "invisible opacity-0")}>{drawn?.[k.id] ? <Waiting value={k.id !== on}>{drawn[k.id]}</Waiting> : <Thoughts id={k.id as SceneId} wait={k.id !== on} className="flex flex-1 flex-col justify-center" />}
          <div className="mt-6 flex flex-col gap-x-12 gap-y-4 md:min-h-14 md:flex-row md:items-start md:justify-between"><p className="max-w-[44rem] text-[18px] leading-7 text-fg-2">{k.say}</p><span className="flex shrink-0 items-center gap-2"><Link href={k.to} className={cx(btn, "border border-line-2 bg-surface hover:border-line-3 hover:bg-surface-2")}>{k.more}<Icon name="arrow-right" size={12} /></Link><IconButton name={playing ? "pause" : "play"} title={playing ? "Stop changing" : "Show them one by one"} className="h-11! w-11! motion-reduce:hidden" onClick={() => setPlaying(!playing)} /></span></div>
        </Tabs.Panel>))}</div>
    </Tabs.Root>
  );
}
