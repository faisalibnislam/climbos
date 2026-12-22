/* eslint-disable @next/next/no-img-element */
// Every screen the site shows a visitor's words on, coded. The senders, sellers and apps beside Larkmoor Tea are made up too.
import type { ReactNode } from "react";
import { AppIcon } from "./art";
import { Brand } from "./logos";
import type { Mood } from "./people";
import { Shop, type Spot } from "./shop";

export type SceneId = "website" | "inbox" | "email" | "search-ad" | "social-post" | "deck" | "app-listing" | "ai-answer";
/** `on` names the words, and `side` and `go` say where the note hangs and how far from them. */
export type Pin = { who: string; say: string; mood: Mood; on: string; side: "below" | "above" | "under" | "right" | "left"; go?: number };
export type Mark = (on: string, words: string) => ReactNode;
export const SCENES: Record<SceneId, { bar: string; alt: string; pins: Pin[] }> = {
  website: { bar: "larkmoor.example", alt: "The home page of Larkmoor Tea, a made-up tea shop", pins: [
    { who: "Maya Thompson", say: "I clicked it twice. Nothing happened", mood: "bad", on: "find", side: "below" },
    { who: "Ingrid Solberg", say: "Four farms, and they name them. I like that", mood: "good", on: "farms", side: "right", go: 200 },
    { who: "Robert Hayes", say: "Is this the monthly one my daughter gets?", mood: "unsure", on: "subscribe", side: "under" } ] },
  inbox: { bar: "Mail", alt: "An inbox with Larkmoor Tea’s newsletter among other people’s emails", pins: [{ who: "Priya Nair", say: "They tell me the day it was picked. I’d open that", mood: "good", on: "picked", side: "below" }] },
  email: { bar: "The first spring tea is here", alt: "Larkmoor Tea’s newsletter, opened", pins: [
    { who: "Maya Thompson", say: "$9.50 delivery on one tin? That’s where I stop", mood: "bad", on: "delivery", side: "left", go: 40 },
    { who: "Ingrid Solberg", say: "300 tins makes me want to hurry a little", mood: "good", on: "tins", side: "right", go: 150 } ] },
  "search-ad": { bar: "Search", alt: "A results page with Larkmoor Tea’s ad among other ads", pins: [{ who: "Ingrid Solberg", say: "Wrapped for free. That’s the one I’d click", mood: "good", on: "wrapped", side: "right", go: 60 }] },
  "social-post": { bar: "Your feed", alt: "A photo feed with Larkmoor Tea’s ad in it", pins: [
    { who: "Maya Thompson", say: "Pretty. I stopped for the picture", mood: "good", on: "picture", side: "left", go: 130 },
    { who: "Carlos Mendoza", say: "What does it cost? I’m not opening it to find out", mood: "bad", on: "shop", side: "right", go: 60 } ] },
  deck: { bar: "Larkmoor Tea deck, slide 4 of 12", alt: "A slide from Larkmoor Tea’s investor deck", pins: [
    { who: "Priya Nair", say: "Repeat buyers up to 44%. Say that in the title", mood: "good", on: "repeat", side: "under" },
    { who: "Robert Hayes", say: "I can’t read the small print, so I wonder what it hides", mood: "bad", on: "small", side: "below" } ] },
  "app-listing": { bar: "App store", alt: "An app store’s results with a tea timer app among other apps", pins: [
    { who: "Priya Nair", say: "“The right minute for every tea”. I get it at once", mood: "good", on: "minute", side: "right", go: 190 },
    { who: "Maya Thompson", say: "This one looks like a timer. I’d tap it first", mood: "bad", on: "crumb", side: "left", go: 90 } ] },
  "ai-answer": { bar: "Assistant", alt: "What an AI assistant answers when someone asks for a tea shop", pins: [{ who: "Carlos Mendoza", say: "It leaves out delivery. I’d be annoyed later", mood: "bad", on: "start", side: "below" }] },
};

const MAIL: [string, string, string, string, boolean?][] = [
  ["Jonah Weiss", "Thanks for Sunday", "The kids are still talking about the kite", "9:41 AM", true], ["Larkwhistle Elementary", "Picture day is next Tuesday", "Order forms go home on Friday", "8:57 AM"], ["Saffrell Kitchen", "Five soups for a cold week", "Start with the leek and white bean", "8:12 AM", true],
  ["Larkmoor Tea", "The first spring tea is here", "", "7:30 AM", true], ["Voltmeadow Energy", "Time for a meter reading", "It takes about a minute", "Yesterday"], ["Glimmerbrook Dental", "Reminder: check-up on Dec 29", "Reply to change the time", "Yesterday"], ["Farrowind Travel", "Off-season trips worth the cold", "Three towns with hot springs", "Sat"], ["Crumbwell Bakery", "Pre-order your holiday loaf", "Pickup from the 22nd", "Fri"], ["Lanternfold Cinema", "This week’s films", "Two premieres and a matinee", "Thu"],
];
const APPS: [string, string, ReactNode, string?][] = [
  ["Crumbtime Baking Timer", "Bread and cakes, step by step", <AppIcon key="a" bg="#d9822b" d="M32 14v5M19 33a13 13 0 1 0 26 0a13 13 0 1 0-26 0M32 26v8l6 4" />, "crumb"], ["Larkmoor Steep Timer", "The right minute for every tea", <AppIcon key="b" bg="#31543d" d="M14 26h30c0 15-5 22-15 22S14 41 14 26zM44 30c9-1 9 11-2 11M24 19c-3-4 3-5 0-9M34 19c-3-4 3-5 0-9" />, "minute"],
  ["Platefull Meal Planner", "Plan dinners, shop once", <AppIcon key="c" bg="#2f6670" d="M20 14v36M14 14v11q0 6 6 6t6-6V14M42 50V14q-9 4-9 20h9" />], ["Driftlamp Sleep Sounds", "Rain, trains and quiet rooms", <AppIcon key="d" bg="#3b3663" d="M42 37A17 17 0 1 1 27 16a14 14 0 0 0 15 21z" />], ["Dayfold Calendar", "Your week on one page", <AppIcon key="e" bg="#a12f4b" d="M15 20h34v29H15zM15 29h34M24 14v8M40 14v8" />],
];
const HITS: [string, string, string, string[]?, boolean?][] = [
  ["quillbeck.example › how-it-works", "Loose leaf tea gift | Rated 4.7 of 5 | Read Reviews", "Pick a box, add a card and choose the day it arrives."], ["larkmoor.example › gifts", "Loose Leaf Tea Gifts | Picked by Four Family Farms | In Tins, Posted in a Day", "Twelve teas with the picking date on every tin. From $14. ", ["Gift sets", "Delivery prices"], true],
  ["coppervane.example › guarantee", "Speak to an Expert | 20 Minutes Free", "Tell us who it’s for and we’ll suggest three teas."], ["umberfield.example › near-you", "Pay Monthly | Clear Total Price", "Tea subscriptions with no joining fee."],
];
const plain: Mark = (_, words) => words;

export function Screen({ id, mark = plain }: { id: SceneId; mark?: Mark }) {
  switch (id) {
    case "website": return <Shop page="home" mark={(t: Spot, w) => mark(t, w)} />;
    case "inbox": return (
      <div className="scr mail">
        <aside><span>Inbox <span>4</span></span><span>Starred</span><span>Sent</span><span>Drafts</span><span>Spam</span><span>Trash</span></aside>
        <div>{MAIL.map(([from, subject, more, at, fresh]) => <div key={from} className={`line${fresh ? " new" : ""}${from === "Larkmoor Tea" ? " ours" : ""}`}><span className="from"><Brand name={from} />{from}</span><span className="cut" style={more ? undefined : { overflow: "visible" }}>{subject} <span className="soft">{more || <>{mark("picked", "Picked on 4 April,")} in your kitchen by Friday</>}</span></span><span className="soft">{at}</span></div>)}</div>
      </div>
    );
    case "email": return <div className="scr"><div className="letter"><img src="/site/pictures/hills.webp" alt="" width={1120} height={380} loading="lazy" /><h3>The first spring tea is here</h3><p>It came from Hollow Farm this morning, and there are {mark("tins", "300 tins")}. The date on the lid says 4 April.</p><span className="go">See the spring tea</span><small>{mark("delivery", "Delivery is $9.50,")} or free with two tins.</small></div></div>;
    case "search-ad": return (
      <div className="scr"><div className="query"><div>loose leaf tea gift</div><b>Search</b></div>
        <div className="results">{HITS.map(([url, title, text, links, ours]) => <div key={url} className="hit"><span style={{ display: "flex", alignItems: "center", gap: "calc(9 * var(--u))" }}><Brand name={ours ? "Larkmoor Tea" : url.split(".")[0]!} size={24} /><span className="soft">{url}</span><span className="tag">Ad</span></span><h4>{title}</h4><span className="soft">{text}{ours && <>{mark("wrapped", "Wrapped as a present")} for free.</>}</span>{links && <div className="links">{links.map((l) => <span key={l}>{l}</span>)}</div>}</div>)}</div>
      </div>
    );
    case "social-post": return (
      <div className="scr feed">
        <div className="side"><b>Your groups</b><i style={{ width: "70%" }} /><i style={{ width: "52%" }} /><i style={{ width: "61%" }} /></div>
        <div className="post">
          <div className="who"><Brand name="Larkmoor Tea" size={36} /><span><b>Larkmoor Tea</b><br /><span className="soft">Sponsored</span></span></div>
          <p style={{ padding: "0 calc(15 * var(--u)) calc(12 * var(--u))" }}>Our spring tea was picked on 4 April. The date is on the tin, so you know how fresh it is.</p>
          <div className="photo" style={{ position: "relative" }}><img src="/site/pictures/spring.webp" alt="" width={900} height={1125} loading="lazy" style={{ height: "calc(400 * var(--u))", objectFit: "cover" }} /><span style={{ position: "absolute", left: "44%", top: "50%" }}>{mark("picture", "\u2007\u2007")}</span></div>
          <div className="shopbar"><span><b>300 tins of spring tea</b><br /><span className="soft">larkmoor.example</span></span><span className="cta">{mark("shop", "Shop now")}</span></div>
          <div className="acts"><span>Like</span><span>Comment</span><span>Share</span><span>Hide</span></div>
        </div>
        <div className="side"><b>Birthdays today</b><i style={{ width: "58%" }} /><i style={{ width: "74%" }} /></div>
      </div>
    );
    case "deck": return (
      <div className="scr deckpage"><h3>We grew 34% in a year, on four farms and no advertising</h3>
        <div className="years">{([["2023", "$112,900", 112.9], ["2024", "$152,000", 152], ["2025", "$203,700", 203.7]] as const).map(([y, r, n]) => <div key={y}><b>{r}</b><i style={{ height: `calc(${n * 0.88} * var(--u))`, opacity: y === "2025" ? 1 : 0.55 }} />{y}</div>)}<div className="big"><b>{mark("repeat", "44%")}</b>of buyers order again, up from 31% in 2023</div></div>
        <small>{mark("small", "Figures exclude wholesale,")} subscriptions paused for more than 60 days and refunds after 30 days.</small>
      </div>
    );
    case "app-listing": return <div className="scr apps"><h3>tea timer</h3>{APPS.map(([name, sub, icon, on]) => <div key={name} className="app">{icon}<span><b>{name}</b><span className="soft">{on ? mark(on, sub) : sub}</span></span><span className="get">Get</span></div>)}</div>;
    case "ai-answer": return (
      <div className="scr chat"><div className="ask">Where can I buy fresh loose leaf tea online?</div>
        <div className="say"><p>A few small shops print the picking date on their tins, which is the simplest sign of fresh tea.</p><ul><li><b>Larkmoor Tea</b> sells loose tea from four family farms, in tins with the picking date on the lid. {mark("start", "Tins start at $14.")}</li><li>Your local tea shop can often tell you when a tea arrived.</li></ul><p>Buy small amounts and use them within a year.</p></div><span className="src">Source: Larkmoor Tea, our farms</span>
      </div>
    );
  }
}
