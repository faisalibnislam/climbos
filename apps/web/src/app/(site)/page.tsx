import { ButtonLink, Pill } from "@/components/ui";
import { IconArrowRight, IconCheck, IconInbox, IconSpark, IconTarget } from "@/components/icons";

const steps = [
  { icon: IconTarget, title: "Paste your website", body: "climbOS audits your site, checks how AI search sees you, and sizes up your competitors." },
  { icon: IconSpark, title: "Get a costed plan", body: "What to do next, ranked by profit, with the cost, effort, likely impact and the evidence behind each step." },
  { icon: IconInbox, title: "Approve, then measure", body: "Nothing goes live without your yes. Every action is tracked afterwards, so you see what worked." },
];

const areas = [
  "Lead finding and enrichment", "SEO and AI search", "Creators and affiliates", "Analytics and conversion",
  "Email, SMS and reviews", "Ads and social", "Product and service profit", "Forecasts and planning",
  "Experiments", "Customer insights",
];

const plan = [
  { title: "Fix 14 pages missing meta descriptions", impact: "+3–6% organic clicks", cost: "12 credits", tone: "good" as const },
  { title: "Find 40 dental clinics in Leeds that fit", impact: "8–15 qualified leads", cost: "40 credits", tone: "good" as const },
  { title: "Win-back email to 212 lapsed customers", impact: "+18–30 orders", cost: "Needs approval", tone: "warn" as const },
];

export default function Home() {
  return (
    <div className="flex flex-col">
      <section className="mx-auto grid max-w-6xl items-center gap-12 px-4 pb-16 pt-16 sm:px-6 lg:grid-cols-[1.1fr_1fr] lg:pt-24">
        <div className="flex flex-col gap-6">
          <Pill tone="good">Open source · built for small businesses</Pill>
          <h1 className="text-[40px] leading-[1.05] tracking-[-0.025em] sm:text-[52px]">
            Your growth team, <span className="text-fg-3">with you</span> in charge of what goes live.
          </h1>
          <p className="max-w-xl text-[17px] leading-relaxed text-fg-2">
            climbOS connects to your website, store, ads and email, finds what is holding growth back, and plans the
            work, judged by profit rather than traffic. You approve every email, post and ad change.
          </p>
          <div className="flex flex-wrap gap-2">
            <ButtonLink href="/sign-in" className="h-10 px-4 text-sm">
              Start free <IconArrowRight />
            </ButtonLink>
            <ButtonLink href="/#how" variant="secondary" className="h-10 px-4 text-sm">See how it works</ButtonLink>
          </div>
        </div>

        <div className="rounded-xl border border-line bg-shell p-2 shadow-sm">
          <div className="rounded-lg border border-line bg-surface">
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
              <div>
                <p className="text-[13px] font-medium">This week&apos;s plan</p>
                <p className="text-xs text-fg-3">Acme Dental · ranked by expected profit</p>
              </div>
              <span className="figure text-2xl">£4,120</span>
            </div>
            <ul>
              {plan.map((p) => (
                <li key={p.title} className="group flex items-center gap-3 border-b border-line px-4 py-3 last:border-0 hover:bg-hover">
                  <span className="grid size-5 shrink-0 place-items-center rounded-full border border-line-3 text-transparent group-hover:border-leaf group-hover:text-sage">
                    <IconCheck width={12} height={12} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-medium">{p.title}</p>
                    <p className="text-xs text-fg-3">{p.impact}</p>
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

      <section className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-14 sm:px-6">
        <h2 className="text-xl">What climbOS covers</h2>
        <ul className="flex flex-wrap gap-2">
          {areas.map((a) => (
            <li key={a} className="rounded-full border border-line bg-surface px-3 py-1 text-[13px] text-fg-2 hover:border-line-3 hover:text-fg">{a}</li>
          ))}
        </ul>
        <p className="text-[13px] text-fg-3">For stores, local and service businesses, agencies and SaaS in the US, UK, Canada and Australia.</p>
      </section>
    </div>
  );
}
