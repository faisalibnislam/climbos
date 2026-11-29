import type { Metadata } from "next";
import { ButtonLink, ComingSoon, Pill } from "@/components/ui";
import { IconCheck, IconInbox, IconSpark, IconTarget } from "@/components/icons";
import { PrimaryCta } from "@/components/site/auth-cta";

export const metadata: Metadata = {
  title: { absolute: "climbOS: find leads, plan your growth, approve what goes live" },
  description:
    "climbOS audits your website, finds leads that fit, and plans the work that grows your business. You approve every email, post and page before it goes live.",
};

// Only claims that work today. Things still being built are listed as coming soon.
const steps = [
  { icon: IconTarget, title: "Paste your website", body: "climbOS checks your site for speed, search basics and the pages that need work, and gives it a score." },
  { icon: IconSpark, title: "Get a ranked plan", body: "What to do next, ranked by likely impact, with the effort and the evidence behind each step." },
  { icon: IconInbox, title: "Approve, then measure", body: "Nothing goes live without your yes. Connect your search and analytics accounts to see what changed afterwards." },
];

const areas = [
  "Finding and enriching leads", "Sales pipeline", "Outreach emails", "Website audit and SEO", "Landing pages and forms",
  "Email journeys", "Social content calendar", "Creators and affiliates", "Search and site analytics", "Experiments",
  "Customer feedback",
];

const comingSoon = ["Store sales and profit", "Ads", "Forecasts from your sales"];

const plan = [
  { title: "Fix 14 pages missing meta descriptions", impact: "More clicks from search", cost: "Quick win", tone: "good" as const },
  { title: "Find 40 dental clinics in Leeds that fit", impact: "New leads for your pipeline", cost: "40 credits", tone: "good" as const },
  { title: "Welcome email for new enquiries", impact: "Follow up every form fill", cost: "Needs approval", tone: "warn" as const },
];

export default function Home() {
  return (
    <div className="flex flex-col">
      <section className="mx-auto grid w-full max-w-6xl items-center gap-10 px-4 pb-16 pt-12 sm:px-6 sm:pt-16 lg:grid-cols-[1.1fr_1fr] lg:gap-12 lg:pt-24">
        <div className="flex min-w-0 flex-col gap-6">
          <Pill tone="good">Open source · built for small businesses</Pill>
          <h1 className="text-[34px] leading-[1.08] tracking-[-0.025em] [overflow-wrap:anywhere] sm:text-[52px] sm:leading-[1.05]">
            Your growth team, <span className="text-fg-3">with you</span> in charge of what goes live.
          </h1>
          <p className="max-w-xl text-[16px] leading-relaxed text-fg-2 sm:text-[17px]">
            climbOS audits your website, finds leads that fit, and plans the work that grows your business. You approve
            every email, post and page before it goes live.
          </p>
          <div className="flex flex-wrap gap-2">
            <PrimaryCta />
            <ButtonLink href="/#how" variant="secondary" className="h-10 px-4 text-sm">See how it works</ButtonLink>
          </div>
        </div>

        <div className="mx-auto w-full min-w-0 max-w-md rounded-xl border border-line bg-shell p-2 shadow-sm lg:max-w-none">
          <div className="rounded-lg border border-line bg-surface">
            <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
              <div className="min-w-0">
                <p className="text-[13px] font-medium">This week&apos;s plan</p>
                <p className="truncate text-xs text-fg-3">Acme Dental · ranked by likely impact</p>
              </div>
              <span className="flex shrink-0 items-baseline gap-1">
                <span className="figure text-2xl">72</span>
                <span className="text-xs text-fg-3">/100</span>
              </span>
            </div>
            <ul>
              {plan.map((p) => (
                <li key={p.title} className="group flex items-center gap-3 border-b border-line px-4 py-3 last:border-0 hover:bg-hover">
                  <span className="grid size-5 shrink-0 place-items-center rounded-full border border-line-3 text-transparent group-hover:border-leaf group-hover:text-sage">
                    <IconCheck width={12} height={12} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 text-[13px] font-medium sm:truncate">{p.title}</p>
                    <p className="truncate text-xs text-fg-3">{p.impact}</p>
                  </div>
                  <Pill tone={p.tone}>{p.cost}</Pill>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      <section id="how" className="border-y border-line bg-shell">
        <div className="mx-auto grid max-w-6xl gap-3 px-4 py-14 sm:grid-cols-3 sm:px-6">
          {steps.map(({ icon: Icon, title, body }) => (
            <div key={title} className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-5 hover:-translate-y-px hover:border-line-3 hover:shadow-sm">
              <span className="grid size-8 place-items-center rounded-md bg-lime-soft text-sage"><Icon /></span>
              <h2 className="text-[15px]">{title}</h2>
              <p className="text-[13px] leading-relaxed text-fg-2">{body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-14 sm:px-6">
        <h2 className="text-xl">What climbOS does today</h2>
        <ul className="flex flex-wrap gap-2">
          {areas.map((a) => (
            <li key={a} className="rounded-full border border-line bg-surface px-3 py-1 text-[13px] text-fg-2 hover:border-line-3 hover:text-fg">{a}</li>
          ))}
        </ul>
        <ComingSoon title="On the way" body="We're building these next. They'll appear in your workspace when they're ready." items={comingSoon} className="max-w-xl" />
        <p className="text-[13px] text-fg-3">For local and service businesses, agencies, SaaS and online shops in the US, UK, Canada and Australia.</p>
      </section>
    </div>
  );
}
