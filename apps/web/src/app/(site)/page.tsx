import type { Metadata } from "next";
import Image from "next/image";
import { PrimaryCta } from "@/components/site/auth-cta";
import { DemoPanel } from "@/components/site/demo-panel";
import { SHOTS, type Shot } from "./shots";

export const metadata: Metadata = {
  title: { absolute: "climbOS: find the people who fit, approve every email before it goes" },
  description:
    "climbOS is a sales and marketing app for small teams on the Mac. It finds leads, checks their emails, drafts outreach and holds every campaign for an owner's approval.",
};

// Only what the Mac app does today. Screenshots are the app itself on a sample workspace (see shots.ts).
const STEPS: { title: string; body: string; shot: Shot }[] = [
  {
    title: "Find the people who fit",
    body: "Search the Directory, where every people and company list your team brings in is merged into one record per person, by title, seniority, industry, country and company size. Keep the ones who fit as leads.",
    shot: SHOTS.find,
  },
  {
    title: "Fill in what's missing",
    body: "Enrich works out a missing work email from the company's pattern and keeps it only when the mailbox exists. When someone changes job, their old email is marked unverified.",
    shot: SHOTS.person,
  },
  {
    title: "Write it once, send it at the right time",
    body: "Emails and follow-ups with merge fields and templates, sent from your own Gmail, Outlook or SMTP mailbox inside sending hours, in each person's own time zone.",
    shot: SHOTS.schedule,
  },
  {
    title: "An owner approves it",
    body: "A campaign sends nothing until an Owner or Admin approves it. Edits to a running campaign wait for approval too, while the approved version keeps going.",
    shot: SHOTS.approve,
  },
  {
    title: "Follow up and close",
    body: "Replies land in one inbox, sorted by label. Not interested stops the emails, an away reply moves the next one, and deals move through your own pipeline stages.",
    shot: SHOTS.pipeline,
  },
];

const MAC: { title: string; body: string }[] = [
  {
    title: "Your data is on your Mac",
    body: "climbOS keeps its database on the Mac, so search is quick and keeps working without the internet.",
  },
  {
    title: "Your team stays in step",
    body: "Teammates' Macs share changes over the office network or the climbOS relay, sealed in transit. Two people can edit one lead and both edits stay.",
  },
  {
    title: "Local AI does the tidying",
    body: "Models on the Mac clean up job titles and names and spot duplicate people in the background, at the pace you choose.",
  },
];

const FEATURES: { title: string; body: string }[] = [
  { title: "Signals", body: "Hiring, recent funding and job changes at the companies you target." },
  { title: "Saved search alerts", body: "A note when new people match a search you saved." },
  { title: "Pipeline", body: "Your own stages with win chances, lost reasons and a report." },
  { title: "Landing pages", body: "Pages with lead forms, built in the same app." },
  { title: "Ask climbOS", body: "An assistant that finds, explains and tidies records for you." },
  { title: "Export", body: "The Directory as one CSV, Excel, SQL or Parquet file." },
  { title: "Undo", body: "Merges can be undone for 30 days, in your leads and the Directory." },
  { title: "Roles", body: "Owners, Admins and Members, with an audit log of who did what." },
];

// The screenshots are whole Mac windows with their own corners, so they get a shadow, not a frame.
const windowShadow = "drop-shadow-[0_12px_32px_rgb(22_24_21/0.14)] drop-shadow-[0_1px_2px_rgb(22_24_21/0.10)]";

function Screenshot({ shot, priority = false, sizes }: { shot: Shot; priority?: boolean; sizes: string }) {
  return <Image src={shot.src} alt={shot.alt} width={shot.width} height={shot.height} priority={priority} sizes={sizes} className={`block h-auto w-full ${windowShadow}`} />;
}

export default function Home() {
  return (
    <div className="flex flex-col">
      <section className="overflow-hidden bg-shell">
        <div className="mx-auto flex max-w-6xl flex-col gap-12 px-4 pt-14 sm:px-6 sm:pt-20 lg:gap-16 lg:pt-24">
          <div className="flex max-w-3xl flex-col gap-6">
            <h1 className="text-site-display [text-wrap:balance]">Find the people who fit. Approve every email before it goes.</h1>
            <p className="max-w-[60ch] text-body text-fg-2 sm:text-title sm:font-normal sm:leading-relaxed">
              climbOS is a sales and marketing app for small teams on the Mac. It finds leads, checks their emails and drafts the outreach, then waits for an owner&apos;s yes.
            </p>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
              <PrimaryCta href="/#demo" />
              <p className="text-meta text-fg-2">Invite-only beta. We set it up with your team.</p>
            </div>
          </div>
          {/* The app window sits on the band's lower edge and runs off to the right on wide screens. */}
          <div className="-mb-[12%] sm:-mr-24 lg:-mr-48">
            <Screenshot shot={SHOTS.hero} priority sizes="(min-width: 1280px) 1350px, 100vw" />
          </div>
        </div>
      </section>

      <section id="how" aria-labelledby="how-title" className="scroll-mt-14 border-t border-line bg-surface">
        <div className="mx-auto flex max-w-6xl flex-col gap-14 px-4 py-16 sm:px-6 lg:gap-20 lg:py-24">
          <div className="flex max-w-2xl flex-col gap-2">
            <h2 id="how-title" className="text-site-headline">
              From a search to a signed deal
            </h2>
            <p className="text-body text-fg-2">Five steps, one app, and a person in charge of what goes out.</p>
          </div>
          <ol className="flex flex-col gap-14 lg:gap-24">
            {STEPS.map((step, i) => (
              <li key={step.title} className="grid items-center gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] lg:gap-12">
                <div className="flex max-w-md flex-col gap-2">
                  <span className="figure text-title text-sage">{i + 1}</span>
                  <h3 className="text-page-title">{step.title}</h3>
                  <p className="text-body text-fg-2">{step.body}</p>
                </div>
                <Screenshot shot={step.shot} sizes="(min-width: 1024px) 740px, 100vw" />
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section id="mac" aria-labelledby="mac-title" className="scroll-mt-14 border-y border-line bg-shell">
        <div className="mx-auto grid max-w-6xl items-center gap-10 px-4 py-16 sm:px-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] lg:gap-14 lg:py-24">
          <div className="flex flex-col gap-8">
            <div className="flex flex-col gap-2">
              <h2 id="mac-title" className="text-site-headline">
                A Mac app, not another browser tab
              </h2>
              <p className="text-body text-fg-2">Built for Macs with Apple silicon.</p>
            </div>
            <dl className="flex flex-col gap-6">
              {MAC.map((m) => (
                <div key={m.title} className="flex flex-col gap-1 border-l-2 border-leaf pl-4">
                  <dt className="text-title">{m.title}</dt>
                  <dd className="text-body text-fg-2">{m.body}</dd>
                </div>
              ))}
            </dl>
          </div>
          <Screenshot shot={SHOTS.mac} sizes="(min-width: 1024px) 660px, 100vw" />
        </div>
      </section>

      <section id="features" aria-labelledby="features-title" className="scroll-mt-14">
        <div className="mx-auto flex max-w-6xl flex-col gap-10 px-4 py-16 sm:px-6 lg:py-24">
          <h2 id="features-title" className="text-site-headline">
            Also in climbOS
          </h2>
          <dl className="grid gap-x-10 gap-y-7 sm:grid-cols-2 lg:grid-cols-4">
            {FEATURES.map((f) => (
              <div key={f.title} className="flex flex-col gap-1 border-t border-line-2 pt-3">
                <dt className="text-title">{f.title}</dt>
                <dd className="text-body text-fg-2">{f.body}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      <section id="demo" aria-labelledby="demo-title" className="scroll-mt-14 border-t border-line bg-shell">
        <div className="mx-auto grid max-w-6xl items-start gap-10 px-4 py-16 sm:px-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] lg:gap-16 lg:py-24">
          <div className="flex flex-col gap-3">
            <h2 id="demo-title" className="text-site-headline">
              See it with your own market
            </h2>
            <p className="max-w-[48ch] text-body text-fg-2">A short call: we search for your kind of customer with you and draft a first campaign together.</p>
          </div>
          <DemoPanel />
        </div>
      </section>
    </div>
  );
}
