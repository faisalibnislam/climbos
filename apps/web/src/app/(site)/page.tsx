import type { Metadata } from "next";
import type { ReactNode } from "react";
import { IconArrowRight, IconCheck, IconCircleCheck, IconIntent, IconLock, IconMail, IconShieldCheck, IconSync, IconUsers } from "@/components/icons";
import { DemoPanel } from "@/components/site/demo-panel";
import { ProductDemo } from "@/components/site/demos";
import { HeroFragments, HeroHeadline } from "@/components/site/hero-headline";

export const metadata: Metadata = {
  title: { absolute: "climbOS: outbound sales for small teams, in one Mac app" },
  description:
    "Search 137 million people, email them from your own inbox and turn every reply into a deal. Nothing sends until an owner approves it. An invite-only beta for Mac.",
};

// Every claim below is in the shipped Mac app (HANDOFF.md, docs/gaps-2026-12.md). The Directory figure is the
// owner's Directory as measured in docs/directory-speed-2026-12.md (137.4M people). Not claimed on purpose: landing
// page publishing, journeys, social posting, ads, warm-up, open tracking, store and Google data.

const CONTROL: { icon: ReactNode; title: string; body: string }[] = [
  { icon: <IconCircleCheck />, title: "Approval before sending", body: "Every sequence waits for an owner's yes." },
  { icon: <IconUsers />, title: "Roles", body: "Owners, admins and members each see and do what their role allows." },
  { icon: <IconLock />, title: "An audit log in plain words", body: "Who changed what, and when, in sentences you can read." },
];

// Made-up entries, in the words the app's audit log uses.
const AUDIT: [string, string, string][] = [
  ["MO", "Maya Ortiz approved the campaign Dental practices in Texas.", "9:02 AM"],
  ["JP", "Jon Park sent Dental practices in Texas for approval.", "8:47 AM"],
  ["JP", "Jon Park added 248 people to the list Dental practices in Texas.", "8:31 AM"],
  ["MO", "Maya Ortiz connected maya@brightline.example (Gmail).", "Mon"],
  ["MO", "Maya Ortiz invited Jon Park as a member.", "Mon"],
];

const tile = "flex flex-col gap-6 rounded-panel bg-white p-6 ring-1 ring-line sm:p-7";
const tileText = (title: string, body: string) => (
  <div className="mt-auto flex flex-col gap-1">
    <h3 className="font-display text-site-title text-lime-ink">{title}</h3>
    <p className="text-body text-fg-2">{body}</p>
  </div>
);

const wrap = "mx-auto w-full max-w-[64rem] px-5 sm:px-8";
/** The examples are wider than the text, so the full Leads screen has room. */
const wide = "mx-auto w-full max-w-[76rem] px-5 sm:px-8";

export default function Home() {
  return (
    <div className="overflow-x-clip">
      {/* Hero: deep green into lime into white, the headline typing itself, the first example rising out of it. */}
      <section
        aria-labelledby="hero-title"
        className="relative isolate bg-[linear-gradient(180deg,var(--lime-ink)_0%,var(--pine)_34%,#5f7f3a_54%,var(--leaf)_68%,var(--lime)_80%,#fff_96%)]"
      >
        <HeroFragments />
        <div className={`${wrap} flex flex-col gap-8 pb-56 pt-6 sm:pt-10 lg:pb-72 lg:pt-12`}>
          <HeroHeadline id="hero-title" />
          <div className="flex flex-wrap items-center gap-2">
            <a href="#demo" className="inline-flex h-10 items-center rounded-control bg-white px-4 text-ui font-medium text-lime-ink hover:bg-white/90 active:scale-[0.97]">
              Request a demo
            </a>
            <a
              href="#product"
              className="inline-flex h-10 items-center gap-1.5 rounded-control bg-white/10 px-4 text-ui font-medium text-white hover:bg-white/15 active:scale-[0.97]"
            >
              See it work <IconArrowRight />
            </a>
          </div>
        </div>
      </section>

      {/* The product window, rising into the hero: it opens on Leads and can be clicked through. */}
      <section id="product" aria-label="climbOS, screen by screen" className="relative -mt-40 scroll-mt-6 lg:-mt-56">
        <div className={wide}>
          <ProductDemo />
        </div>
      </section>

      {/* Control: words on the left, the audit log they describe on the right. */}
      <section aria-labelledby="control-title" className="py-24 lg:py-32">
        <div className={`${wrap} grid items-center gap-12 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:gap-16`}>
          <div className="flex flex-col gap-5">
            <h2 id="control-title" className="font-display text-site-display text-lime-ink">
              Nothing goes out until an owner says yes
            </h2>
            <p className="max-w-[44ch] text-site-lede text-fg-2">Your team writes the campaigns. An owner approves each one before the first email leaves, and climbOS writes down who did what.</p>
            <ul className="flex flex-col gap-4 border-t border-line pt-6">
              {CONTROL.map((c) => (
                <li key={c.title} className="flex gap-3">
                  <span className="mt-0.5 text-sage [&>svg]:size-4">{c.icon}</span>
                  <span className="flex flex-col gap-0.5">
                    <span className="text-ui font-medium text-lime-ink">{c.title}</span>
                    <span className="text-body text-fg-2">{c.body}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
          <div aria-hidden className="overflow-hidden rounded-panel bg-white text-fg shadow-[0_24px_64px_-28px_rgb(30_39_25/0.3)] ring-1 ring-line">
            <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
              <span className="text-ui font-medium">Audit log</span>
              <span className="text-meta text-fg-3">Everyone · This week</span>
            </div>
            <ul>
              {AUDIT.map(([who, text, when], i) => (
                <li key={text} className={`flex items-start gap-3 border-b border-line px-5 py-3.5 last:border-b-0 ${i === 0 ? "bg-lime-soft/60" : ""}`}>
                  <span className="grid size-7 shrink-0 place-items-center rounded-full bg-sage-soft text-caption text-sage">{who}</span>
                  <span className="min-w-0 flex-1 pt-1 text-ui">{text}</span>
                  <span className="tnum shrink-0 pt-1 text-meta text-fg-3">{when}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* Yours: four tiles, each with its own small picture of the thing it describes. */}
      <section id="more" aria-labelledby="more-title" className="scroll-mt-6 bg-lime-soft py-24 lg:py-32">
        <div className={`${wrap} flex flex-col gap-12`}>
          <div className="flex max-w-[40rem] flex-col gap-4">
            <h2 id="more-title" className="font-display text-site-display text-lime-ink">
              Your mailbox, your Mac, your data
            </h2>
            <p className="text-site-lede text-fg-2">climbOS runs on your team&apos;s Macs and sends from the mailboxes you already use.</p>
          </div>
          <div aria-label="More of what climbOS does" className="grid gap-4 md:grid-cols-2">
            <div className={tile}>
              <ul aria-hidden className="flex flex-col gap-2">
                {[
                  ["Gmail", "maya@brightline.example"],
                  ["Outlook", "jon@brightline.example"],
                ].map(([kind, address]) => (
                  <li key={address} className="flex items-center gap-3 rounded-card border border-line-2 px-3 py-2.5">
                    <span className="grid size-7 place-items-center rounded-control bg-surface-2 text-fg-2 [&>svg]:size-3.5">
                      <IconMail />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-ui">{address}</span>
                      <span className="text-meta text-fg-3">{kind}</span>
                    </span>
                    <span className="text-meta text-sage">Connected</span>
                  </li>
                ))}
                <li className="text-meta text-fg-3">Sends Tue to Thu, 9 AM to 4 PM</li>
              </ul>
              {tileText("Sends from your own mailbox", "Gmail, Outlook or any SMTP mailbox, inside the hours you set.")}
            </div>
            <div className={tile}>
              <div aria-hidden className="flex flex-col gap-3">
                <span className="figure text-site-headline text-lime-ink">248 checked</span>
                <span className="flex h-3 overflow-hidden rounded-full">
                  <span className="bg-leaf" style={{ width: `${(241 / 248) * 100}%` }} />
                  <span className="flex-1 bg-amber" />
                </span>
                <span className="flex gap-4 text-meta text-fg-2">
                  <span className="flex items-center gap-1.5">
                    <span className="size-2 rounded-full bg-leaf" /> <span className="tnum">241</span> valid
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="size-2 rounded-full bg-amber" /> <span className="tnum">7</span> catch-all
                  </span>
                </span>
              </div>
              {tileText("Every address checked first", "Bad addresses come out before you write a word.")}
            </div>
            <div className={tile}>
              <ul aria-hidden className="flex flex-col gap-2">
                {[
                  ["Harbor View Dental opened a second office", "2 days ago"],
                  ["Lakeline Smiles is hiring a hygienist", "4 days ago"],
                  ["Cedar Ridge Orthodontics has a new practice manager", "1 week ago"],
                ].map(([text, when]) => (
                  <li key={text} className="flex items-start gap-3">
                    <span className="mt-0.5 text-sage [&>svg]:size-4">
                      <IconIntent />
                    </span>
                    <span className="min-w-0 flex-1 text-ui">{text}</span>
                    <span className="shrink-0 text-meta text-fg-3">{when}</span>
                  </li>
                ))}
              </ul>
              {tileText("Buying signals", "Hiring, funding, new offices and new leaders.")}
            </div>
            <div className={tile}>
              <ul aria-hidden className="flex flex-col gap-2">
                {[
                  ["Maya's MacBook Pro", "In step just now"],
                  ["Jon's iMac", "In step 2 minutes ago"],
                ].map(([mac, when]) => (
                  <li key={mac} className="flex items-center gap-3 rounded-card border border-line-2 px-3 py-2.5">
                    <span className="grid size-7 place-items-center rounded-control bg-surface-2 text-fg-2 [&>svg]:size-3.5">
                      <IconSync />
                    </span>
                    <span className="min-w-0 flex-1 truncate text-ui">{mac}</span>
                    <span className="flex items-center gap-1 text-meta text-sage">
                      <IconCheck className="size-3" /> {when}
                    </span>
                  </li>
                ))}
                <li className="flex items-center gap-1.5 text-meta text-fg-3">
                  <IconShieldCheck className="size-3" /> Encrypted between your Macs
                </li>
              </ul>
              {tileText("Your team, in step", "Your team's Macs stay in step, encrypted.")}
            </div>
          </div>
          <p className="text-body text-fg-2">Also in climbOS: import any CSV, export to CSV or Excel, and find US companies that just raised money.</p>
        </div>
      </section>

      <section id="demo" aria-labelledby="demo-title" className="scroll-mt-6 bg-[linear-gradient(180deg,#fff_0%,var(--lime-soft)_100%)]">
        <div className={`${wrap} grid items-start gap-10 py-20 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)] lg:gap-14 lg:py-28`}>
          <div className="flex flex-col gap-4">
            <h2 id="demo-title" className="font-display text-site-display text-lime-ink">
              See it with your own customers
            </h2>
            <p className="max-w-[40ch] text-site-lede text-fg-2">climbOS is an invite-only beta. A short call, then we set it up with your team.</p>
          </div>
          <DemoPanel />
        </div>
      </section>
    </div>
  );
}
