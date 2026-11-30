import type { Metadata } from "next";
import { ButtonLink, DataTable, Pill, type Column } from "@/components/ui";
import { IconCheck } from "@/components/icons";
import { PrimaryCta } from "@/components/site/auth-cta";
import { PLANS, TOPUP_PACKS, formatCredits, type Plan, type PlanId } from "@/lib/plans";

export const metadata: Metadata = { title: "Pricing", description: "climbOS plans and what each one includes. Request a demo to get started." };

// Owner decision (2026-11-30): no prices on the site for now, only the plans and what's in them.
const POPULAR: PlanId = "growth";

/** In every plan. */
const EVERY_PLAN = [
  "Website audit and growth plan",
  "Leads, pipeline and outreach from your own mailbox",
  "Email journeys, landing pages and a social calendar",
  "Creators, affiliates and experiments",
  "Team members and approvals",
  "Credit top-ups whenever you need them",
];

const credits = (p: Plan) => (p.monthlyCredits ? `${formatCredits(p.monthlyCredits)} a month` : "None");
const paid = (p: Plan) => (p.monthlyCredits ? "Included, paid with credits" : "With top-up credits");

// What changes between plans. On phones each plan becomes a stacked card with these facts.
const COLUMNS: Column<Plan>[] = [
  {
    key: "plan",
    header: "Plan",
    cell: (p) => (
      <span className="flex items-center gap-2">
        {p.name}
        {p.id === POPULAR ? <Pill tone="good">Popular</Pill> : null}
      </span>
    ),
  },
  { key: "credits", header: "Credits", cell: credits, align: "right" },
  { key: "paid", header: "AI writing and paid data", cell: paid },
];

const names = TOPUP_PACKS.map((t) => t.name);
const TOPUP_NAMES = names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names.at(-1)}` : (names[0] ?? "");

const FAQ: { q: string; a: string }[] = [
  { q: "What is a credit?", a: "Credits pay for the work that costs us money to run, like AI writing and verified email addresses. Everything else is included in your plan." },
  { q: "Do unused credits carry over?", a: "Yes. Credits you don't use stay on your account for next month." },
  {
    q: "What happens if I run out?",
    a: `Ask us for a top-up pack (${TOPUP_NAMES}), or move to a bigger plan. Nothing is charged without you choosing it.`,
  },
  { q: "How much does it cost?", a: "We go through plans and prices with you on your demo call, and set up the plan that fits." },
  { q: "How do I get started?", a: "Request a demo. climbOS is invite-only for now: we show you around on your own website, then set up your workspace with you." },
  { q: "Can I change or cancel my plan?", a: "Yes. Tell us and we change it. If you cancel, you keep your plan until the end of the period you paid for." },
  { q: "Is there a free plan?", a: "Yes. The Free plan includes every tool that doesn't need paid data." },
  { q: "Does anything go live without me?", a: "No. Emails, posts, pages and ad changes wait in Approvals until an owner or editor says yes." },
];

export default function Pricing() {
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-14 px-4 py-14 sm:px-6 lg:py-20">
      <header className="flex max-w-[60ch] flex-col gap-3">
        <h1 className="text-site-headline">Plans with credits included</h1>
        <p className="text-body text-fg-2">Every plan has the full set of tools. Credits pay for AI work and paid data, such as verified email addresses.</p>
      </header>

      <section aria-labelledby="plans-title" className="flex flex-col gap-6">
        <h2 id="plans-title" className="sr-only">
          Plans
        </h2>
        <ul className="grid gap-3 lg:grid-cols-5">
          {PLANS.map((p) => {
            const popular = p.id === POPULAR;
            return (
              <li
                key={p.id}
                className={`flex flex-col gap-3 rounded-card border bg-surface p-4 max-lg:sm:flex-row max-lg:sm:items-start max-lg:sm:justify-between ${popular ? "border-leaf" : "border-line"}`}
              >
                <div className="flex min-w-0 flex-col gap-1">
                  <div className="flex items-center gap-2">
                    <h3 className="text-title">{p.name}</h3>
                    {popular ? <Pill tone="good">Popular</Pill> : null}
                  </div>
                  <p className="text-ui text-fg-2">{p.blurb}</p>
                </div>
                <div className="flex flex-col gap-1 lg:mt-auto lg:border-t lg:border-line lg:pt-3 max-lg:sm:items-end max-lg:sm:text-right">
                  <span className="figure text-title">{p.monthlyCredits ? formatCredits(p.monthlyCredits) : "No"}</span>
                  <span className="text-meta text-fg-2">credits a month</span>
                </div>
              </li>
            );
          })}
        </ul>
        <div className="flex flex-col items-start gap-3 rounded-card bg-surface-2 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-col gap-1">
            <p className="text-section-title">Prices are set with you on a short demo call</p>
            <p className="text-ui text-fg-2">We show you climbOS on your own website, then pick the plan that fits.</p>
          </div>
          <PrimaryCta />
        </div>
      </section>

      <section aria-labelledby="every-title" className="grid gap-8 lg:grid-cols-[1fr_1.4fr] lg:gap-12">
        <div className="flex flex-col gap-3">
          <h2 id="every-title" className="text-title">
            Every plan includes
          </h2>
          <ul className="flex flex-col gap-2">
            {EVERY_PLAN.map((item) => (
              <li key={item} className="flex items-start gap-2 text-body">
                <IconCheck className="mt-1 shrink-0 text-sage" />
                {item}
              </li>
            ))}
          </ul>
        </div>
        <div className="flex min-w-0 flex-col gap-3">
          <h2 className="text-title">What changes between plans</h2>
          <DataTable caption="Plans compared" columns={COLUMNS} rows={PLANS} rowKey={(p) => p.id} />
        </div>
      </section>

      <section aria-labelledby="faq-title" className="flex flex-col gap-6">
        <h2 id="faq-title" className="text-title">
          Questions
        </h2>
        <dl className="grid gap-x-12 gap-y-6 md:grid-cols-2">
          {FAQ.map((f) => (
            <div key={f.q} className="flex flex-col gap-1.5">
              <dt className="text-section-title">{f.q}</dt>
              <dd className="max-w-[60ch] text-body text-fg-2">{f.a}</dd>
            </div>
          ))}
        </dl>
      </section>

      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-8">
        <ButtonLink href="/demo" variant="secondary" size="lg">
          Request a demo
        </ButtonLink>
        <p className="text-ui text-fg-2">Bring your website address and we&apos;ll show you climbOS on it.</p>
      </div>
    </div>
  );
}
