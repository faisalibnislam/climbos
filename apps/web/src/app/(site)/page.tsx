import type { Metadata } from "next";
import type { ReactNode } from "react";
import { IconCheck, IconCircleCheck, IconLaptop, IconLock, IconPlus, IconSync } from "@/components/icons";
import { Disclosure } from "@/components/ui/disclosure";
import { DemoPanel } from "@/components/site/demo-panel";
import { HeroEmail } from "@/components/site/hero-email";
import {
  AppWindowMoment,
  AskMoment,
  FindMoment,
  PipelineMoment,
  SequenceMoment,
  SignalsMoment,
  UniboxMoment,
  VerifyMoment,
} from "@/components/site/moments";

export const metadata: Metadata = {
  title: { absolute: "climbOS: outbound sales for small teams, in one Mac app" },
  description:
    "Find the people who fit, check their emails, run sequences from your own mailbox and turn replies into deals. Nothing sends until an owner approves it. An invite-only beta for Mac.",
};

// Every claim below is in the shipped Mac app (HANDOFF.md, docs/gaps-2026-12.md). Not claimed on purpose:
// landing page publishing, journeys, social posting, ads, warm-up, open tracking, store and Google data.
// The product pictures are hand-made HTML with made-up sample data (components/site/moments.tsx).

const STEPS: [string, string][] = [
  ["Find", "Search for your kind of customer. Every email is checked first."],
  ["Write", "Build a sequence that sends from your own Gmail, Outlook or SMTP."],
  ["Approve", "An owner says yes. Then it sends, inside the hours you set."],
  ["Close", "Replies are sorted for you. The good ones become deals."],
];

const FEATURES: { title: string; body: string; moment: ReactNode; span: string; bold?: boolean }[] = [
  {
    title: "Find the people who fit",
    body: "Filter by industry, place, size and role. Everyone is ranked by how closely they match your best customers.",
    moment: <FindMoment />,
    span: "lg:col-span-4",
    bold: true,
  },
  { title: "Check every email", body: "Bad addresses come out before you write.", moment: <VerifyMoment />, span: "lg:col-span-2" },
  { title: "Know when to write", body: "New offices, hiring, funding and new leaders.", moment: <SignalsMoment />, span: "lg:col-span-2" },
  { title: "Sequences in your voice", body: "Emails, call tasks, variants and merge fields.", moment: <SequenceMoment />, span: "lg:col-span-2" },
  { title: "Ask climbOS", body: "Press ⌘J and ask. It checks with you before it acts.", moment: <AskMoment />, span: "lg:col-span-2" },
  {
    title: "Every reply, sorted",
    body: "One inbox for every mailbox, labelled for you. Not now sets a follow-up; an away reply pauses the person.",
    moment: <UniboxMoment />,
    span: "lg:col-span-3",
    bold: true,
  },
  { title: "Replies become deals", body: "Move deals along and see what you won this month.", moment: <PipelineMoment />, span: "lg:col-span-3", bold: true },
];

const DIFFERENT: { title: string; body: string; icon: ReactNode }[] = [
  { icon: <IconCircleCheck />, title: "Approval is built in", body: "Owners and Admins approve every campaign. Nobody sends by accident." },
  { icon: <IconLaptop />, title: "Your data stays on your Mac", body: "climbOS keeps its own database on the Mac, so search is instant and works offline." },
  { icon: <IconSync />, title: "Your team stays in step", body: "Changes travel between your team's Macs, encrypted. Two people can edit one lead and both edits stay." },
  { icon: <IconLock />, title: "Private by default", body: "Ask climbOS masks email addresses and phone numbers before anything goes to a cloud model." },
];

const FAQ: { q: string; a: string }[] = [
  { q: "Who is climbOS for?", a: "Small teams that find and email their own customers: agencies, consultancies, software companies and service businesses." },
  { q: "Do I need a Mac?", a: "Yes, a Mac with Apple silicon. Each person runs climbOS on their own Mac, and the Macs keep each other up to date." },
  {
    q: "How does sending work?",
    a: "climbOS sends from your own Gmail, Outlook or SMTP mailbox, inside your sending hours, once an Owner or Admin approves the campaign. Your Macs do the sending, so one of them needs to be on.",
  },
  { q: "Can I bring my own lists?", a: "Yes. Import a CSV of any size, or look people up by email address or LinkedIn link. Duplicates merge in bulk and can be unmerged for 30 days." },
  { q: "How do I get access?", a: "climbOS is an invite-only beta. Request a demo and we'll show you around in a short call, then set it up with your team." },
];

const wrap = "mx-auto w-full max-w-[80rem] px-5 sm:px-8";

export default function Home() {
  return (
    <div className="isolate overflow-x-clip">
      {/* Hero: a bold headline, then the whole app on a lime stage. */}
      <section aria-labelledby="hero-title" className="relative isolate">
        {/* A faint grid and a lime glow behind the headline. */}
        <div
          aria-hidden
          className="absolute inset-x-0 top-0 -z-10 h-[44rem] bg-[linear-gradient(to_right,var(--line-2)_1px,transparent_1px),linear-gradient(to_bottom,var(--line-2)_1px,transparent_1px)] bg-[size:64px_64px] [mask-image:radial-gradient(ellipse_60%_70%_at_50%_0%,#000,transparent)]"
        />
        <div aria-hidden className="absolute left-1/2 top-24 -z-10 h-[36rem] w-[64rem] -translate-x-1/2 rounded-full bg-[radial-gradient(closest-side,rgb(195_239_136/0.55),transparent)] blur-3xl" />
        <div className={`${wrap} flex flex-col items-center gap-14 pb-20 pt-16 sm:pt-20 lg:gap-16 lg:pb-28 lg:pt-24`}>
          <div className="flex max-w-4xl flex-col items-center gap-7 text-center">
            <h1 id="hero-title" className="font-display text-site-hero text-lime-ink">
              Find clients. Email them. Close them.
            </h1>
            <p className="max-w-[46ch] text-site-lede text-lime-ink/70">
              climbOS is one Mac app for the whole job. It finds the people who fit, writes from your own mailbox and sorts every reply. Nothing sends until you
              approve it.
            </p>
            <HeroEmail />
            <p className="text-ui text-lime-ink/55">An invite-only beta for Macs with Apple silicon.</p>
          </div>
          <div className="w-full rounded-panel bg-lime px-3 pb-3 pt-3 sm:px-8 sm:pb-16 sm:pt-20 lg:px-14">
            <AppWindowMoment />
          </div>
        </div>
      </section>

      {/* How it works: the four steps, in order, on a lime band. */}
      <section id="how" aria-labelledby="how-title" className="scroll-mt-14 bg-lime text-lime-ink">
        <div className={`${wrap} flex flex-col gap-12 py-16 lg:py-24`}>
          <h2 id="how-title" className="font-display text-site-display">
            Four steps, one app
          </h2>
          <ol className="grid gap-x-8 gap-y-10 sm:grid-cols-2 lg:grid-cols-4">
            {STEPS.map(([title, body], i) => (
              <li key={title} className="flex flex-col gap-3">
                <span className="flex items-center gap-3">
                  <span className="figure grid size-9 place-items-center rounded-full bg-white text-ui text-lime-ink">{i + 1}</span>
                  {i < STEPS.length - 1 && <span aria-hidden className="h-px flex-1 bg-lime-ink/25 max-lg:hidden" />}
                </span>
                <h3 className="font-display text-site-headline">{title}</h3>
                <p className="max-w-[30ch] text-site-lede text-lime-ink/75">{body}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* Features: a bento of product moments. */}
      <section id="features" aria-labelledby="features-title" className="scroll-mt-14 py-20 lg:py-28">
        <div className={`${wrap} flex flex-col gap-12`}>
          <div className="flex flex-col gap-4">
            <h2 id="features-title" className="max-w-[18ch] font-display text-site-display text-lime-ink">
              Everything outbound needs, in one place
            </h2>
            <p className="max-w-[46ch] text-site-lede text-lime-ink/70">From the first search to the signed deal, without switching tools.</p>
          </div>
          <div className="grid gap-4 lg:grid-cols-6">
            {FEATURES.map((f) => (
              <article
                key={f.title}
                className={`flex flex-col gap-6 overflow-hidden rounded-panel p-5 text-lime-ink sm:p-7 ${f.bold ? "bg-lime" : "bg-lime-soft"} ${f.span}`}
              >
                <div className="flex flex-col gap-1.5">
                  <h3 className="font-display text-site-headline">{f.title}</h3>
                  <p className="max-w-[52ch] text-body text-lime-ink/70">{f.body}</p>
                </div>
                <div className="mt-auto">{f.moment}</div>
              </article>
            ))}
          </div>
        </div>
      </section>

      {/* Built differently: why a Mac app. */}
      <section id="mac" aria-labelledby="mac-title" className="scroll-mt-14 border-t border-line py-20 lg:py-28">
        <div className={`${wrap} grid gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] lg:gap-16`}>
          <h2 id="mac-title" className="max-w-[12ch] font-display text-site-display text-lime-ink">
            Your Mac does the work
          </h2>
          <div className="grid gap-x-10 gap-y-12 sm:grid-cols-2">
            {DIFFERENT.map((d) => (
              <div key={d.title} className="flex flex-col gap-4">
                <span className="grid size-11 place-items-center rounded-control bg-lime text-lime-ink [&>svg]:size-5">{d.icon}</span>
                <h3 className="font-display text-site-title text-lime-ink">{d.title}</h3>
                <p className="max-w-[40ch] text-body text-lime-ink/70">{d.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section id="faq" aria-labelledby="faq-title" className="scroll-mt-14 border-t border-line py-20 lg:py-28">
        <div className={`${wrap} grid gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] lg:gap-16`}>
          <h2 id="faq-title" className="font-display text-site-display text-lime-ink">
            Questions
          </h2>
          <div className="flex flex-col border-t border-line-3">
            {FAQ.map((f) => (
              <Disclosure
                key={f.q}
                chevron={false}
                className="border-b border-line-3"
                summaryClassName="justify-between gap-6 py-5 font-display text-site-title text-lime-ink"
                panelClassName="max-w-[60ch] pb-6 text-site-lede text-lime-ink/70"
                summary={
                  <>
                    <span>{f.q}</span>
                    <IconPlus aria-hidden className="size-5 shrink-0 text-lime-ink/60 transition-transform duration-200 group-data-[open]/disclosure:rotate-45" />
                  </>
                }
              >
                {f.a}
              </Disclosure>
            ))}
          </div>
        </div>
      </section>

      {/* Request a demo, on lime. */}
      <section id="demo" aria-labelledby="demo-title" className="scroll-mt-14 bg-lime text-lime-ink">
        <div className={`${wrap} grid items-start gap-12 py-20 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] lg:gap-20 lg:py-28`}>
          <div className="flex flex-col gap-6">
            <h2 id="demo-title" className="font-display text-site-display">
              See it with your own customers
            </h2>
            <p className="max-w-[44ch] text-site-lede text-lime-ink/75">A short call, then we set it up with your team.</p>
            <ul className="flex flex-col gap-3">
              {["We search for your kind of customer together", "Draft a first campaign, ready for approval", "See how it runs on your team's Macs"].map((p) => (
                <li key={p} className="flex items-start gap-3 text-site-lede">
                  <span className="mt-1 grid size-5 shrink-0 place-items-center rounded-full bg-white">
                    <IconCheck className="size-3" />
                  </span>
                  {p}
                </li>
              ))}
            </ul>
          </div>
          <div className="[&>div]:border-transparent [&>div]:shadow-[0_24px_56px_-20px_rgb(30_39_25/0.35)]">
            <DemoPanel />
          </div>
        </div>
      </section>
    </div>
  );
}
