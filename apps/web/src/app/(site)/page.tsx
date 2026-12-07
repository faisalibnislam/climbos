import type { Metadata } from "next";
import Image from "next/image";
import type { ReactNode } from "react";
import {
  IconCheck,
  IconCircleCheck,
  IconCompose,
  IconDatabase,
  IconDeal,
  IconInbox,
  IconIntent,
  IconLaptop,
  IconLock,
  IconPlus,
  IconSearch,
  IconSend,
  IconShield,
  IconShieldCheck,
  IconSync,
  IconTarget,
  IconUsers,
} from "@/components/icons";
import { Disclosure } from "@/components/ui/disclosure";
import { DemoPanel } from "@/components/site/demo-panel";
import { HeroEmail } from "@/components/site/hero-email";
import { ProductTour, type TourStep } from "@/components/site/product-tour";
import { SHOTS, type Shot } from "./shots";

export const metadata: Metadata = {
  title: { absolute: "climbOS: outbound sales for small teams, in one Mac app" },
  description:
    "Find the people who fit, check their emails, run sequences from your own mailbox and turn replies into deals. Nothing sends until an owner approves it. An invite-only beta for Mac.",
};

// Every claim below is in the shipped Mac app (HANDOFF.md, docs/gaps-2026-12.md). Not claimed on purpose:
// landing page publishing, journeys, social posting, ads, warm-up, open tracking, store and Google data.
// Screenshots are the app itself on a fictional sample workspace (see shots.ts).

const TOUR: TourStep[] = [
  {
    key: "find",
    tab: "Find",
    icon: <IconSearch />,
    title: "Find the people who fit",
    body: "Search for people by what makes them a buyer, then keep the ones who fit as leads.",
    points: [
      { lead: "Filters that matter", text: "Role, seniority, industry, company size, place and time in the role." },
      { lead: "Best fit first", text: "A model on your Mac ranks people against your business profile and suggests searches." },
      { lead: "Look anyone up", text: "Paste an email address or a LinkedIn link to find the person." },
      { lead: "Saved searches", text: "climbOS tells you when new people match a search you saved." },
    ],
    shot: SHOTS.find,
  },
  {
    key: "enrich",
    tab: "Enrich",
    icon: <IconShieldCheck />,
    title: "Know the email works before you write",
    body: "Fill in what's missing and keep only the addresses that will arrive.",
    points: [
      { lead: "Work emails from the pattern", text: "Enrich works out a missing email from how the company writes them, and keeps it only when the mailbox exists." },
      { lead: "Catch-all kept apart", text: "Addresses a server accepts blindly get their own status and their own campaign switch." },
      { lead: "Job changes", text: "When someone moves, their old email is marked unverified and you see where they went." },
      { lead: "Companies from a website", text: "Add a company by its web address and climbOS reads its name." },
    ],
    shot: SHOTS.person,
  },
  {
    key: "write",
    tab: "Write",
    icon: <IconCompose />,
    title: "Write once, personal every time",
    body: "Sequences of emails and follow-ups that read as if each one was written by hand.",
    points: [
      { lead: "Steps, variants and merge fields", text: "Spintax and fallbacks for when a field is empty, with a preview for each person." },
      { lead: "Task steps", text: "Add a call or a LinkedIn visit between emails. climbOS reminds you; it never contacts anyone itself." },
      { lead: "Templates and snippets", text: "Shared across your team." },
      { lead: "From your own mailbox", text: "Gmail, Outlook or SMTP, inside sending hours, in each person's own time zone." },
    ],
    shot: SHOTS.hero,
  },
  {
    key: "approve",
    tab: "Approve",
    icon: <IconCircleCheck />,
    title: "Nothing goes out without a yes",
    body: "Every campaign waits for an Owner or Admin. A person stays in charge of what your company sends.",
    points: [
      { lead: "Approval before sending", text: "A campaign sends nothing until an Owner or Admin approves it." },
      { lead: "Edits wait too", text: "Changes to a running campaign need approval, while the approved version keeps going." },
      { lead: "Before you launch", text: "A checklist that catches what's missing, ending in Send for approval." },
      { lead: "Test send", text: "Send the email to yourself and read it the way they will." },
    ],
    shot: SHOTS.approve,
  },
  {
    key: "reply",
    tab: "Reply",
    icon: <IconInbox />,
    title: "Every reply sorted, and acted on",
    body: "Replies from every mailbox land in one inbox, labelled so you know where to start.",
    points: [
      { lead: "One inbox", text: "Search, assign, label and act on up to 500 conversations at once." },
      { lead: "Labelled for you", text: "Interested, Meeting booked, Question, Not now, Wrong person, Out of office." },
      { lead: "Labels that act", text: "Not now sets a task for 60 days later. An away reply holds the next email until they're back." },
      { lead: "From reply to deal", text: "Create a deal or a task, forward or answer, right from the conversation." },
    ],
    shot: SHOTS.inbox,
  },
  {
    key: "close",
    tab: "Close",
    icon: <IconDeal />,
    title: "See what turns into revenue",
    body: "Deals move through your own stages, with the whole history on each one.",
    points: [
      { lead: "Your own stages", text: "With win chances and lost reasons." },
      { lead: "Reports", text: "Win rate, time in stage, won by source and campaign, and a weighted forecast." },
      { lead: "The whole history", text: "Emails and replies show in the deal's timeline." },
      { lead: "Overview", text: "Pipeline, sent, replies, meetings and won over the last 30 days." },
    ],
    shot: SHOTS.reports,
  },
];

const CATALOGUE: { title: string; icon: ReactNode; items: [string, string][] }[] = [
  {
    title: "Prospecting",
    icon: <IconTarget />,
    items: [
      ["Directory search", "Role, seniority, industry, size, place, time in role"],
      ["Best-fit ranking", "Against your business profile, on your Mac"],
      ["Look-up", "By email address or LinkedIn link"],
      ["Similar companies", "More like the ones that already buy"],
      ["Saved search alerts", "When new people match"],
    ],
  },
  {
    title: "Signals",
    icon: <IconIntent />,
    items: [
      ["15 intent detectors", "Hiring, funding, leadership, news, website and registry changes"],
      ["Job changes", "Who moved, and where to"],
      ["Recently raised money", "From US Form D filings"],
      ["Engagement", "Replies and meetings become signals too"],
    ],
  },
  {
    title: "Records and lists",
    icon: <IconDatabase />,
    items: [
      ["People and companies", "Owners, tags, lead status, notes and history"],
      ["CSV import", "Any size, in 5,000-row parts"],
      ["Calls, meetings and tasks", "Logged on the record, with reminders"],
      ["Duplicates", "Merge in bulk, undo for 30 days"],
      ["Trash", "Restore what was deleted"],
    ],
  },
  {
    title: "Outreach",
    icon: <IconSend />,
    items: [
      ["Sequences", "Steps, variants, spintax and merge fields"],
      ["Task steps", "Calls and LinkedIn visits between emails"],
      ["Templates and snippets", "Shared by the team"],
      ["Sending hours", "In each person's own time zone"],
      ["Your own mailboxes", "Gmail, Outlook or SMTP"],
    ],
  },
  {
    title: "Sending safety",
    icon: <IconShield />,
    items: [
      ["Owner approval", "Before anything sends, and after edits"],
      ["One-click unsubscribe", "With a suppression list"],
      ["Bounces stop the person", "Hard bounces end their emails"],
      ["Away replies", "Hold the next email until they're back"],
      ["Never contact", "A switch on any person"],
    ],
  },
  {
    title: "Team and data",
    icon: <IconUsers />,
    items: [
      ["Team sync", "Over the office network or the climbOS relay, encrypted"],
      ["Roles", "Owner, Admin and Member, with an audit log in words"],
      ["Export", "CSV, Excel, SQL, Parquet or JSON Lines"],
      ["Webhooks", "Signed events to your own tools"],
      ["Backups", "Back up and restore on the Mac"],
    ],
  },
];

const DIFFERENT: { title: string; body: string; icon: ReactNode }[] = [
  { icon: <IconCircleCheck />, title: "Approval is built in", body: "Owners and Admins approve every campaign and every change to one. Members draft; nobody sends by accident." },
  { icon: <IconLaptop />, title: "Your data is on your Mac", body: "climbOS keeps its own database on the Mac, so search is quick and keeps working without the internet." },
  { icon: <IconSync />, title: "Your team stays in step", body: "Changes travel between your team's Macs, sealed in transit. Two people can edit one lead and both edits stay." },
  { icon: <IconLock />, title: "Private by default", body: "The assistant masks email addresses and phone numbers before anything goes to a cloud model." },
];

const FAQ: { q: string; a: string }[] = [
  {
    q: "Who is climbOS for?",
    a: "Small sales and marketing teams that find and email their own customers: agencies, consultancies, software companies and service businesses with a few people selling.",
  },
  {
    q: "Do I need a Mac?",
    a: "Yes. climbOS is a Mac app for Macs with Apple silicon. Each person on the team runs it on their own Mac, and the Macs keep each other up to date.",
  },
  {
    q: "Where does my data live?",
    a: "In climbOS's own database on your Mac. Your team's changes travel between your Macs over the office network or the climbOS relay, encrypted on the way, and you can back up and restore on the Mac.",
  },
  {
    q: "How does sending work?",
    a: "climbOS sends from your own Gmail, Outlook or SMTP mailbox, inside the sending hours you set, and only after an Owner or Admin approves the campaign. Your Macs do the sending, so at least one of them needs to be on.",
  },
  {
    q: "Can I bring my own lists?",
    a: "Yes. Import a CSV of any size, look people up by email address or LinkedIn link, or add a company by its website. Duplicates can be merged in bulk and unmerged for 30 days.",
  },
  {
    q: "How do I get access?",
    a: "climbOS is an invite-only beta. Request a demo and we'll show you around in a short call, then set it up with your team.",
  },
];

const DEMO_POINTS = [
  "We search for your kind of customer with you",
  "Draft a first campaign together, ready for an owner's approval",
  "See how climbOS runs on your team's Macs and keeps them in sync",
];

const wrap = "mx-auto w-full max-w-[80rem] px-5 sm:px-8";
const windowShadow = "drop-shadow-[0_20px_48px_rgb(22_24_21/0.22)] drop-shadow-[0_1px_2px_rgb(22_24_21/0.12)]";

function Screenshot({ shot, priority = false, sizes, className = "" }: { shot: Shot; priority?: boolean; sizes: string; className?: string }) {
  return <Image src={shot.src} alt={shot.alt} width={shot.width} height={shot.height} priority={priority} sizes={sizes} className={`block h-auto ${windowShadow} ${className}`} />;
}

/** A centred section heading: the title and one line under it. */
function Heading({ id, title, lede, tone = "light" }: { id: string; title: string; lede: string; tone?: "light" | "dark" }) {
  return (
    <div className="mx-auto flex max-w-3xl flex-col items-center gap-4 text-center">
      <h2 id={id} className={`text-site-display ${tone === "dark" ? "text-white dark:text-fg" : "text-pine"}`}>
        {title}
      </h2>
      <p className={`max-w-[56ch] text-site-lede [text-wrap:balance] ${tone === "dark" ? "text-white/75 dark:text-fg-2" : "text-fg-2"}`}>{lede}</p>
    </div>
  );
}

/** A feature told beside its screen: title, one paragraph, the capabilities, the window on a stage. */
function Spotlight({ id, title, body, points, shot, flip = false }: { id: string; title: string; body: string; points: string[]; shot: Shot; flip?: boolean }) {
  return (
    <section aria-labelledby={id} className={`${wrap} grid items-center gap-10 py-16 lg:grid-cols-2 lg:gap-16 lg:py-24`}>
      <div className={`flex flex-col gap-5 ${flip ? "lg:order-2" : ""}`}>
        <h2 id={id} className="text-site-display text-pine">
          {title}
        </h2>
        <p className="max-w-[48ch] text-site-lede text-fg-2">{body}</p>
        <ul className="flex flex-col gap-3 pt-2">
          {points.map((p) => (
            <li key={p} className="flex items-start gap-3 text-site-lede text-fg">
              <IconCheck className="mt-1.5 shrink-0 text-sage" />
              {p}
            </li>
          ))}
        </ul>
      </div>
      <div className={`relative aspect-[5/4] overflow-hidden rounded-panel bg-pine dark:bg-surface-2 ${flip ? "lg:order-1" : ""}`}>
        <Screenshot shot={shot} sizes="(min-width: 1024px) 760px, 130vw" className="absolute left-[8%] top-[10%] w-[130%] max-w-none" />
      </div>
    </section>
  );
}

export default function Home() {
  return (
    <div className="flex flex-col overflow-x-clip">
      {/* Hero: one full-lime band, fixed lime and lime-ink in both colour schemes. */}
      <section className="overflow-hidden bg-lime text-lime-ink">
        <div className={`${wrap} flex flex-col items-center pt-12 text-center sm:pt-16 lg:pt-20`}>
          <p className="inline-flex h-7 items-center rounded-full border border-lime-ink/50 px-3 text-meta">Invite-only beta for Mac</p>
          <h1 className="mt-6 max-w-[21ch] text-site-hero">Outbound sales for small teams, in one Mac app</h1>
          <p className="mt-6 max-w-[58ch] text-site-lede text-lime-ink/80 [text-wrap:balance]">
            Find the people who fit, check their emails, run sequences from your own mailbox and turn the replies into deals. Nothing sends until an owner says yes.
          </p>
          <div className="mt-8 flex w-full flex-col items-center gap-3">
            <HeroEmail />
            <p className="text-meta text-lime-ink/70">We set it up with your team.</p>
          </div>
          {/* The app window rises out of the band; its lower part is cut off by the band's edge. */}
          <div className="relative mt-12 h-[48vw] max-h-[600px] w-full min-w-0 sm:mt-14">
            <Screenshot shot={SHOTS.hero} priority sizes="(min-width: 1280px) 1216px, 100vw" className="mx-auto w-full max-w-[76rem]" />
          </div>
        </div>
      </section>

      <section id="tour" aria-labelledby="tour-title" className="scroll-mt-14 py-20 lg:py-28">
        <div className={`${wrap} flex flex-col gap-12 lg:gap-16`}>
          <Heading id="tour-title" title="From first search to signed deal" lede="Six steps, one app. Pick a step to see what climbOS does there." />
          <ProductTour steps={TOUR} />
        </div>
      </section>

      <div className="border-t border-line-2">
        <Spotlight
          id="signals-title"
          title="Know when to reach out"
          body="climbOS watches the companies in your deals and lists every week and tells you what changed, so your first line has a reason."
          points={[
            "Hiring, funding, leadership, news, website and registry changes",
            "Job changes: who moved, and where they went",
            "Companies that recently raised money",
            "Replies and booked meetings become signals on the company",
          ]}
          shot={SHOTS.signals}
        />
      </div>
      <div className="border-t border-line-2">
        <Spotlight
          id="ask-title"
          flip
          title="An assistant that asks first"
          body="Ask climbOS on any page with ⌘J. It finds, explains and tidies your records, and checks with you before it changes anything."
          points={[
            "Asks before it sends, spends, deletes or merges",
            "Masks email addresses and phone numbers before anything reaches a cloud model",
            "Every action it takes is in the audit log",
            "Push-to-talk voice, transcribed on your Mac",
          ]}
          shot={SHOTS.ask}
        />
      </div>

      <section id="features" aria-labelledby="features-title" className="scroll-mt-14 border-t border-line-2 py-20 lg:py-28">
        <div className={`${wrap} flex flex-col gap-12 lg:gap-16`}>
          <Heading id="features-title" title="Everything in climbOS today" lede="Built and working in the Mac app now. No roadmap promises." />
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {CATALOGUE.map((g) => (
              <div key={g.title} className="flex flex-col gap-5 rounded-panel border border-line bg-surface p-6 shadow-xs">
                <div className="flex items-center gap-3">
                  <span className="grid size-10 place-items-center rounded-control bg-lime-soft text-sage">{g.icon}</span>
                  <h3 className="text-site-title text-pine">{g.title}</h3>
                </div>
                <ul className="flex flex-col gap-3">
                  {g.items.map(([t, d]) => (
                    <li key={t} className="flex flex-col border-t border-line pt-3">
                      <span className="text-body font-semibold text-fg">{t}</span>
                      <span className="text-ui text-fg-2">{d}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section id="mac" aria-labelledby="mac-title" className="scroll-mt-14 bg-pine py-20 text-white lg:py-28 dark:bg-surface-2 dark:text-fg">
        <div className={`${wrap} flex flex-col gap-12 lg:gap-16`}>
          <Heading id="mac-title" tone="dark" title="Built differently" lede="A Mac app your team runs together, with a person in charge of what goes out." />
          <div className="grid items-center gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] lg:gap-14">
            <dl className="grid gap-4 sm:grid-cols-2">
              {DIFFERENT.map((d) => (
                <div key={d.title} className="flex flex-col gap-3 rounded-panel bg-white/[0.06] p-5 ring-1 ring-white/10">
                  <span className="grid size-10 place-items-center rounded-control bg-lime text-lime-ink">{d.icon}</span>
                  <dt className="text-site-title">{d.title}</dt>
                  <dd className="text-body text-white/75 dark:text-fg-2">{d.body}</dd>
                </div>
              ))}
            </dl>
            <div className="relative aspect-[5/4] overflow-hidden rounded-panel bg-lime">
              <Screenshot shot={SHOTS.mac} sizes="(min-width: 1024px) 840px, 130vw" className="absolute left-[8%] top-[10%] w-[130%] max-w-none" />
            </div>
          </div>
        </div>
      </section>

      <section id="faq" aria-labelledby="faq-title" className="scroll-mt-14 py-20 lg:py-28">
        <div className={`${wrap} grid gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] lg:gap-16`}>
          <div className="flex flex-col gap-4">
            <h2 id="faq-title" className="text-site-display text-pine">
              Questions
            </h2>
            <p className="max-w-[36ch] text-site-lede text-fg-2">Anything else, ask us on the demo call.</p>
          </div>
          <div className="flex flex-col border-t border-line-3">
            {FAQ.map((f) => (
              <Disclosure
                key={f.q}
                chevron={false}
                className="border-b border-line-3"
                summaryClassName="justify-between gap-6 py-5 text-site-title text-pine"
                panelClassName="max-w-[64ch] pb-6 text-site-lede text-fg-2"
                summary={
                  <>
                    <span>{f.q}</span>
                    <IconPlus aria-hidden className="size-5 shrink-0 text-fg-2 transition-transform duration-200 group-data-[open]/disclosure:rotate-45" />
                  </>
                }
              >
                {f.a}
              </Disclosure>
            ))}
          </div>
        </div>
      </section>

      {/* Pine like the footer below it, so the two read as one closing band. */}
      <section id="demo" aria-labelledby="demo-title" className="scroll-mt-14 bg-pine text-white dark:bg-shell dark:text-fg">
        <div className={`${wrap} grid items-start gap-12 py-20 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] lg:gap-20 lg:py-28`}>
          <div className="flex flex-col gap-6">
            <h2 id="demo-title" className="text-site-display">
              See climbOS with your own market
            </h2>
            <p className="max-w-[44ch] text-site-lede text-white/75 dark:text-fg-2">A short call, then we set it up with your team.</p>
            <ul className="flex flex-col gap-3">
              {DEMO_POINTS.map((p) => (
                <li key={p} className="flex items-start gap-3 text-site-lede text-white/90 dark:text-fg">
                  <IconCheck className="mt-1.5 shrink-0 text-lime" />
                  {p}
                </li>
              ))}
            </ul>
          </div>
          <DemoPanel />
        </div>
      </section>
    </div>
  );
}
