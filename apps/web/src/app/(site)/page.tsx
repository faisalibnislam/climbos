import type { Metadata } from "next";
import type { ReactNode } from "react";
import { IconArrowRight, IconIntent, IconLock, IconMail, IconShieldCheck, IconSync, IconUpload } from "@/components/icons";
import { DemoPanel } from "@/components/site/demo-panel";
import { ApproveDemo, AskDemo, FindDemo, UniboxDemo } from "@/components/site/demos";
import { HeroFragments, HeroHeadline } from "@/components/site/hero-headline";

export const metadata: Metadata = {
  title: { absolute: "climbOS: outbound sales for small teams, in one Mac app" },
  description:
    "Search 137 million people, email them from your own inbox and turn every reply into a deal. Nothing sends until an owner approves it. An invite-only beta for Mac.",
};

// Every claim below is in the shipped Mac app (HANDOFF.md, docs/gaps-2026-12.md). The Directory figure is the
// owner's Directory as measured in docs/directory-speed-2026-12.md (137.4M people). Not claimed on purpose: landing
// page publishing, journeys, social posting, ads, warm-up, open tracking, store and Google data.

const MORE: { icon: ReactNode; title: string; body: string }[] = [
  { icon: <IconShieldCheck />, title: "Email checks", body: "Bad addresses come out before you write." },
  { icon: <IconIntent />, title: "Buying signals", body: "Hiring, funding, new offices and new leaders." },
  { icon: <IconMail />, title: "Your own mailbox", body: "Gmail, Outlook or SMTP, inside your sending hours." },
  { icon: <IconSync />, title: "Team sync", body: "Your team's Macs stay in step, encrypted." },
  { icon: <IconLock />, title: "Roles and audit log", body: "Who can send, and a plain record of who did what." },
  { icon: <IconUpload />, title: "Your data, your files", body: "Import any CSV. Export to CSV, Excel and more." },
];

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

      {/* The examples, one per major feature. The first rises into the hero. */}
      <section id="product" aria-label="What climbOS does" className="relative -mt-40 scroll-mt-6 lg:-mt-56">
        <div className={`${wide} flex flex-col gap-16 lg:gap-24`}>
          <FindDemo />
          <ApproveDemo />
          <UniboxDemo />
          <AskDemo />
        </div>
      </section>

      <section id="more" aria-labelledby="more-title" className="scroll-mt-6 py-24 lg:py-32">
        <div className={`${wrap} flex flex-col gap-10`}>
          <h2 id="more-title" className="font-display text-site-headline text-lime-ink">
            And the rest of the job
          </h2>
          <ul className="grid gap-x-8 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
            {MORE.map((m) => (
              <li key={m.title} className="flex gap-3">
                <span className="grid size-9 shrink-0 place-items-center rounded-control bg-lime text-lime-ink [&>svg]:size-4">{m.icon}</span>
                <span className="flex flex-col gap-0.5">
                  <span className="text-ui font-medium text-lime-ink">{m.title}</span>
                  <span className="text-body text-fg-2">{m.body}</span>
                </span>
              </li>
            ))}
          </ul>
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
