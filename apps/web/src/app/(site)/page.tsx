import type { Metadata } from "next";
import type { ReactNode } from "react";
import { IconCheck, IconCircleCheck, IconLaptop, IconLock, IconPlus, IconSync } from "@/components/icons";
import { Disclosure } from "@/components/ui/disclosure";
import { DemoPanel } from "@/components/site/demo-panel";
import { HeroEmail } from "@/components/site/hero-email";
import {
  ApprovalMoment,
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
  ["Find", "Search for your kind of customer. Every email is checked before you write."],
  ["Write", "Build a sequence that sends from your own Gmail, Outlook or SMTP mailbox."],
  ["Approve", "An owner says yes. Then it sends, inside the hours you set."],
  ["Close", "Replies are sorted for you, and the good ones become deals."],
];

const FEATURES: { title: string; body: string; moment: ReactNode; span: string }[] = [
  {
    title: "Find the people who fit",
    body: "Filter by industry, place, size and role. climbOS ranks everyone by how closely they match your best customers.",
    moment: <FindMoment />,
    span: "lg:col-span-4",
  },
  { title: "Check every email first", body: "Bad addresses come out before you write. Catch-alls are marked.", moment: <VerifyMoment />, span: "lg:col-span-2" },
  { title: "Know when to write", body: "New offices, hiring, funding and new leaders, as they happen.", moment: <SignalsMoment />, span: "lg:col-span-2" },
  { title: "Sequences in your voice", body: "Emails, call tasks, variants and merge fields, in one plan.", moment: <SequenceMoment />, span: "lg:col-span-2" },
  { title: "Ask climbOS", body: "Press ⌘J and ask about your own data. It checks with you before it acts.", moment: <AskMoment />, span: "lg:col-span-2" },
  {
    title: "Every reply, sorted",
    body: "Replies from every mailbox in one inbox, labelled. Not now sets a follow-up; an away reply pauses the person.",
    moment: <UniboxMoment />,
    span: "lg:col-span-3",
  },
  { title: "Replies become deals", body: "Move deals through your pipeline and see what you won this month.", moment: <PipelineMoment />, span: "lg:col-span-3" },
];

const DIFFERENT: { title: string; body: string; icon: ReactNode }[] = [
  { icon: <IconCircleCheck />, title: "Approval is built in", body: "Owners and Admins approve every campaign and every change to one. Nobody sends by accident." },
  { icon: <IconLaptop />, title: "Your data is on your Mac", body: "climbOS keeps its own database on the Mac, so search is instant and works offline." },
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
/** The soft lime light behind a product card. */
const glow = "pointer-events-none absolute -z-10 rounded-full bg-[radial-gradient(closest-side,rgb(195_239_136/0.3),rgb(195_239_136/0.08)_60%,transparent)] blur-2xl";

export default function Home() {
  return (
    <div className="isolate overflow-x-clip">
      {/* Hero: a short, bold headline beside one live product card. */}
      <section aria-labelledby="hero-title" className="relative">
        <div className={`${wrap} grid items-center gap-14 pb-20 pt-16 sm:pt-20 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] lg:gap-16 lg:pb-28 lg:pt-24`}>
          <div className="flex flex-col items-start gap-7">
            <h1 id="hero-title" className="font-display text-site-hero text-fg">
              Outbound that waits for your yes
            </h1>
            <p className="max-w-[44ch] text-site-lede text-fg-2">
              climbOS finds the people who fit, writes to them from your own mailbox and sorts every reply. Nothing sends until an owner approves it.
            </p>
            <HeroEmail />
            <p className="text-ui text-fg-3">An invite-only beta for Macs with Apple silicon.</p>
          </div>
          <div className="relative">
            <div aria-hidden className={`${glow} -inset-x-16 -inset-y-20`} />
            <ApprovalMoment />
          </div>
        </div>
      </section>

      {/* How it works: the four steps, in order. */}
      <section id="how" aria-labelledby="how-title" className="scroll-mt-14 border-y border-line">
        <div className={`${wrap} py-16 lg:py-20`}>
          <h2 id="how-title" className="sr-only">
            How it works
          </h2>
          <ol className="grid gap-x-8 gap-y-10 sm:grid-cols-2 lg:grid-cols-4">
            {STEPS.map(([title, body], i) => (
              <li key={title} className="flex flex-col gap-3">
                <span className="flex items-center gap-3">
                  <span className="figure grid size-7 place-items-center rounded-full bg-lime text-meta text-lime-ink">{i + 1}</span>
                  {i < STEPS.length - 1 && <span aria-hidden className="h-px flex-1 bg-line-3 max-lg:hidden" />}
                </span>
                <h3 className="font-display text-site-title text-fg">{title}</h3>
                <p className="max-w-[34ch] text-body text-fg-2">{body}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* Features: a bento of product moments. */}
      <section id="features" aria-labelledby="features-title" className="scroll-mt-14 py-20 lg:py-28">
        <div className={`${wrap} flex flex-col gap-12`}>
          <div className="flex flex-col gap-4">
            <h2 id="features-title" className="max-w-[18ch] font-display text-site-display text-fg">
              Everything outbound needs, in one app
            </h2>
            <p className="max-w-[46ch] text-site-lede text-fg-2">From the first search to the signed deal, without switching tools.</p>
          </div>
          <div className="grid gap-4 lg:grid-cols-6">
            {FEATURES.map((f) => (
              <article key={f.title} className={`relative isolate flex flex-col gap-6 overflow-hidden rounded-panel border border-line bg-surface p-5 sm:p-6 ${f.span}`}>
                <div className="flex flex-col gap-1.5">
                  <h3 className="font-display text-site-title text-fg">{f.title}</h3>
                  <p className="max-w-[52ch] text-body text-fg-2">{f.body}</p>
                </div>
                <div className="relative mt-auto">
                  <div aria-hidden className={`${glow} -inset-x-10 -bottom-24 top-10 opacity-70`} />
                  {f.moment}
                </div>
              </article>
            ))}
          </div>
        </div>
      </section>

      {/* Built differently: why a Mac app. */}
      <section id="mac" aria-labelledby="mac-title" className="scroll-mt-14 border-t border-line py-20 lg:py-28">
        <div className={`${wrap} grid gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] lg:gap-16`}>
          <h2 id="mac-title" className="max-w-[14ch] font-display text-site-display text-fg">
            Built to run on your Mac
          </h2>
          <div className="grid gap-x-10 gap-y-10 sm:grid-cols-2">
            {DIFFERENT.map((d) => (
              <div key={d.title} className="flex flex-col gap-3 border-t border-line-2 pt-5">
                <span className="text-lime [&>svg]:size-5">{d.icon}</span>
                <h3 className="font-display text-site-title text-fg">{d.title}</h3>
                <p className="max-w-[40ch] text-body text-fg-2">{d.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section id="faq" aria-labelledby="faq-title" className="scroll-mt-14 border-t border-line py-20 lg:py-28">
        <div className={`${wrap} grid gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] lg:gap-16`}>
          <h2 id="faq-title" className="font-display text-site-display text-fg">
            Questions
          </h2>
          <div className="flex flex-col border-t border-line-2">
            {FAQ.map((f) => (
              <Disclosure
                key={f.q}
                chevron={false}
                className="border-b border-line-2"
                summaryClassName="justify-between gap-6 py-5 font-display text-site-title text-fg"
                panelClassName="max-w-[60ch] pb-6 text-site-lede text-fg-2"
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

      <section id="demo" aria-labelledby="demo-title" className="relative isolate scroll-mt-14 overflow-hidden border-t border-line">
        <div aria-hidden className={`${glow} left-1/2 top-0 h-[28rem] w-[60rem] -translate-x-1/2 -translate-y-1/2`} />
        <div className={`${wrap} grid items-start gap-12 py-20 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] lg:gap-20 lg:py-28`}>
          <div className="flex flex-col gap-6">
            <h2 id="demo-title" className="font-display text-site-display text-fg">
              See climbOS with your own market
            </h2>
            <p className="max-w-[44ch] text-site-lede text-fg-2">A short call, then we set it up with your team.</p>
            <ul className="flex flex-col gap-3">
              {["We search for your kind of customer together", "Draft a first campaign, ready for approval", "See how it runs on your team's Macs"].map((p) => (
                <li key={p} className="flex items-start gap-3 text-site-lede text-fg">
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
