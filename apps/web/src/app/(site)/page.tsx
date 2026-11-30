import type { Metadata } from "next";
import type { ReactNode } from "react";
import { ButtonLink, Pill } from "@/components/ui";
import { IconCheck } from "@/components/icons";
import { ApprovalHero } from "@/components/site/approval-hero";
import { PrimaryCta } from "@/components/site/auth-cta";

export const metadata: Metadata = {
  title: { absolute: "climbOS: find leads, plan your growth, approve what goes live" },
  description:
    "climbOS audits your website, finds leads that fit, and plans the work that grows your business. You approve every email, post and page before it goes live.",
};

// Only claims that work today. Things still being built are named as on the way.
const STEPS: { title: string; body: string; crop: ReactNode }[] = [
  {
    title: "Add your website",
    body: "climbOS checks it for speed, search basics and the pages that need work, and gives it a score.",
    crop: <SiteCheckCrop />,
  },
  {
    title: "Get a ranked plan",
    body: "What to do next, ranked by likely impact, with the effort and the evidence behind each step.",
    crop: <PlanCrop />,
  },
  {
    title: "Approve, then measure",
    body: "Nothing goes live without your yes. Connect search and analytics to see what changed afterwards.",
    crop: <ApproveCrop />,
  },
];

const JOBS: { title: string; items: string[] }[] = [
  {
    title: "Find customers",
    items: ["Find and enrich leads that fit", "A sales pipeline", "Outreach from your own mailbox", "Landing pages and forms", "Creators and affiliates"],
  },
  { title: "Keep them", items: ["Email journeys", "A social content calendar", "Customer feedback, sorted by theme"] },
  { title: "See what works", items: ["Website audit and SEO", "Search and site analytics", "Experiments"] },
];

export default function Home() {
  return (
    <div className="flex flex-col">
      <section className="mx-auto grid w-full max-w-6xl items-center gap-12 px-4 pb-16 pt-12 sm:px-6 sm:pt-16 lg:grid-cols-[1.05fr_1fr] lg:gap-16 lg:pb-24 lg:pt-24">
        <div className="flex min-w-0 flex-col gap-6">
          <h1 className="max-w-[15ch] text-site-display [overflow-wrap:anywhere]">climbOS does the growth work. You approve what goes live.</h1>
          <p className="max-w-[52ch] text-body text-fg-2 sm:text-title sm:font-normal sm:leading-relaxed">
            It audits your website, finds leads that fit and drafts the emails, posts and pages. Nothing is sent, published or spent until you say yes.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <PrimaryCta />
            <ButtonLink href="/#how" variant="secondary" size="lg">
              See how it works
            </ButtonLink>
          </div>
          <p className="text-meta text-fg-2">Invite-only for now. We set up your workspace with you.</p>
        </div>
        <ApprovalHero />
      </section>

      <section id="how" aria-labelledby="how-title" className="scroll-mt-14 border-y border-line bg-shell">
        <div className="mx-auto flex max-w-6xl flex-col gap-10 px-4 py-16 sm:px-6 lg:py-20">
          <h2 id="how-title" className="text-site-headline">
            How it works
          </h2>
          <ol className="grid gap-10 md:grid-cols-3 md:grid-rows-[auto_1fr] md:gap-x-6 md:gap-y-4">
            {STEPS.map((step, i) => (
              // A subgrid, so the three crops line up and share one height.
              <li key={step.title} className="flex flex-col gap-4 md:row-span-2 md:grid md:grid-rows-subgrid">
                <div className="flex flex-col gap-2">
                  <span className="figure text-title text-fg-2">{i + 1}</span>
                  <h3 className="text-title">{step.title}</h3>
                  <p className="text-body text-fg-2">{step.body}</p>
                </div>
                <div aria-hidden="true" className="flex flex-col justify-center rounded-card border border-line bg-surface p-3 shadow-xs">
                  {step.crop}
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section aria-labelledby="today-title" className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-4 py-16 sm:px-6 lg:py-20">
        <div className="flex flex-col gap-2">
          <h2 id="today-title" className="text-site-headline">
            What climbOS does today
          </h2>
          <p className="max-w-[60ch] text-body text-fg-2">For local and service businesses, agencies, software companies and online shops in the US, UK, Canada and Australia.</p>
        </div>
        <div className="grid gap-8 md:grid-cols-3 md:gap-6">
          {JOBS.map((job) => (
            <div key={job.title} className="flex flex-col gap-3">
              <h3 className="border-b border-line pb-2 text-title">{job.title}</h3>
              <ul className="flex flex-col gap-2">
                {job.items.map((item) => (
                  <li key={item} className="flex items-start gap-2 text-body">
                    <IconCheck className="mt-1 shrink-0 text-sage" />
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <p className="text-ui text-fg-2">On the way: store sales and profit, ads, and forecasts from your sales. They appear in your workspace when they&apos;re ready.</p>
      </section>

      <section aria-labelledby="demo-title" className="border-t border-line bg-shell">
        <div className="mx-auto flex max-w-6xl flex-col items-start gap-5 px-4 py-16 sm:px-6 md:flex-row md:items-center md:justify-between">
          <div className="flex flex-col gap-2">
            <h2 id="demo-title" className="text-site-headline">
              See it on your own business
            </h2>
            <p className="text-body text-fg-2">A short call: we run climbOS on your website and set up your first plan with you.</p>
          </div>
          <PrimaryCta />
        </div>
      </section>
    </div>
  );
}

/* Product crops for the three steps: small, static pieces of the real screens. */

function SiteCheckCrop() {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex h-8 items-center rounded-control border border-line-2 px-3 text-ui text-fg">acmedental.co.uk</div>
      <div className="flex flex-col gap-1.5">
        <div className="flex items-baseline justify-between text-meta text-fg-2">
          <span>Site score</span>
          <span>
            <span className="figure text-title text-fg">72</span> of 100
          </span>
        </div>
        <span className="block h-1.5 overflow-hidden rounded-full bg-hover">
          <span className="block h-full w-[72%] rounded-full bg-leaf" />
        </span>
      </div>
    </div>
  );
}

function PlanCrop() {
  const rows: { title: string; tag: string; tone: "good" | "neutral" | "info" }[] = [
    { title: "Fix 14 pages missing descriptions", tag: "Quick win", tone: "good" },
    { title: "Find 40 dental clinics in Leeds", tag: "40 credits", tone: "neutral" },
    { title: "Welcome email for new enquiries", tag: "Needs approval", tone: "info" },
  ];
  return (
    <ul className="flex flex-col divide-y divide-line">
      {rows.map((r) => (
        <li key={r.title} className="flex items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
          <span className="min-w-0 truncate text-ui">{r.title}</span>
          <Pill tone={r.tone}>{r.tag}</Pill>
        </li>
      ))}
    </ul>
  );
}

function ApproveCrop() {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-ui">Welcome email for new enquiries</span>
        <Pill tone="good">Approved</Pill>
      </div>
      <div className="flex items-end justify-between gap-3 border-t border-line pt-3">
        <span className="text-meta text-fg-2">Visits from search</span>
        <svg width="96" height="28" viewBox="0 0 96 28" fill="none" className="text-leaf">
          <path d="M1 24 13 21 25 22 37 17 49 18 61 12 73 13 85 7 95 4" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </div>
    </div>
  );
}
