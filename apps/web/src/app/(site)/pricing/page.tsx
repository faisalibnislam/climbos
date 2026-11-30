import type { Metadata } from "next";
import { ButtonLink, Card, Disclosure, Eyebrow, Pill } from "@/components/ui";
import { IconCheck } from "@/components/icons";
import { PrimaryCta } from "@/components/site/auth-cta";
import { PLANS, PRICES_ARE_PLACEHOLDERS, TOPUP_PACKS, formatCredits, formatUsd, type PlanId } from "@/lib/plans";

export const metadata: Metadata = { title: "Pricing", description: "Monthly climbOS plans with credits included. Request a demo to get started." };

const POPULAR: PlanId = "growth";

// Rows of the comparison table. `true` shows a tick; a string shows as written.
const ROWS: { label: string; values: (planId: PlanId, credits: number) => string | boolean }[] = [
  { label: "Credits each month", values: (_, c) => (c ? formatCredits(c) : "None") },
  { label: "Website audit and growth plan", values: () => true },
  { label: "Leads, pipeline and outreach", values: () => true },
  { label: "Email journeys, landing pages and social calendar", values: () => true },
  { label: "Creators, affiliates and experiments", values: () => true },
  { label: "AI writing and the weekly strategist", values: (_, c) => (c ? "Included with credits" : "With top-up credits") },
  { label: "Verified emails and paid data", values: (_, c) => (c ? "Included with credits" : "With top-up credits") },
  { label: "Credit top-ups", values: () => true },
  { label: "Team members and approvals", values: () => true },
];

const FAQ: { q: string; a: string }[] = [
  {
    q: "What is a credit?",
    a: "Credits pay for the work that costs us money to run, like AI writing and verified email addresses. Everything else is included in your plan.",
  },
  { q: "Do unused credits carry over?", a: "Yes. Credits you don't use stay on your account for next month." },
  { q: "What happens if I run out?", a: "Ask us for a top-up pack, or move to a bigger plan. Nothing is charged without you choosing it." },
  { q: "How do I get started?", a: "Request a demo. climbOS is invite-only for now: we show you around on your own website, then set up your workspace and plan with you." },
  { q: "Can I change or cancel my plan?", a: "Yes. Tell us and we change it. If you cancel, you keep your plan until the end of the period you paid for." },
  { q: "Is there a free plan?", a: "Yes. The Free plan includes every tool that doesn't need paid data." },
  { q: "Does anything go live without me?", a: "No. Emails, posts, pages and ad changes wait in Approvals until an owner or editor says yes." },
  { q: "Is climbOS open source?", a: "Yes. The code is public under the AGPL-3.0 licence, and we run the hosted service at climbos.app." },
];

export default function Pricing() {
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-10 px-4 py-14 sm:px-6">
      <div className="flex max-w-3xl flex-col gap-4">
        <Eyebrow>Pricing</Eyebrow>
        <h1 className="text-3xl">Monthly plans with credits included</h1>
        <p className="text-lg text-fg-2">
          Every plan includes the full set of tools. Credits pay for AI work and paid data, such as verified email
          addresses. Top up whenever you need more.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {PLANS.map((p) => {
          const popular = p.id === POPULAR;
          return (
            <Card key={p.id} className={`flex flex-col gap-3 p-4 ${popular ? "border-leaf shadow-sm" : ""}`}>
              <div className="flex items-center justify-between gap-2">
                <p className="text-[15px] font-medium">{p.name}</p>
                {popular ? <Pill tone="good">Popular</Pill> : null}
              </div>
              <p className="text-2xl tabular-nums">
                {formatUsd(p.priceUsd)}
                <span className="text-xs text-fg-3"> a month</span>
              </p>
              <p className="text-[13px] text-fg-2">{p.blurb}</p>
              <ul className="flex flex-col gap-1 text-[13px]">
                <li className="font-medium">{p.monthlyCredits ? `${formatCredits(p.monthlyCredits)} credits a month` : "No credits included"}</li>
                {p.features.map((f) => (
                  <li key={f} className="text-fg-2">{f}</li>
                ))}
              </ul>
              <div className="mt-auto pt-1">
                {popular ? (
                  <PrimaryCta className="w-full" />
                ) : (
                  <ButtonLink href="/demo" variant="secondary" className="w-full">
                    Request a demo
                  </ButtonLink>
                )}
              </div>
            </Card>
          );
        })}
      </div>

      <section className="flex flex-col gap-3">
        <h2 className="text-xl">Compare plans</h2>
        <div className="relative overflow-x-auto rounded-lg border border-line">
          <table className="w-full min-w-[640px] text-left text-[13px]">
            <thead className="bg-surface-2 text-fg-2">
              <tr>
                <th scope="col" className="px-4 py-2.5 font-medium">Feature</th>
                {PLANS.map((p) => (
                  <th key={p.id} scope="col" className="px-3 py-2.5 text-center font-medium">
                    {p.name}
                    <span className="block text-xs font-normal text-fg-3 tabular-nums">{formatUsd(p.priceUsd)}/mo</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ROWS.map((r) => (
                <tr key={r.label} className="border-t border-line hover:bg-hover">
                  <th scope="row" className="px-4 py-2.5 font-normal">{r.label}</th>
                  {PLANS.map((p) => {
                    const v = r.values(p.id, p.monthlyCredits);
                    return (
                      <td key={p.id} className="px-3 py-2.5 text-center text-fg-2 tabular-nums">
                        {v === true ? (
                          <span className="inline-flex text-sage"><IconCheck /><span className="sr-only">Included</span></span>
                        ) : v === false ? (
                          <span className="text-fg-3">—</span>
                        ) : (
                          v
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-[15px]">Credit top-ups</h2>
        <ul className="flex flex-wrap gap-2">
          {TOPUP_PACKS.map((t) => (
            <li key={t.id} className="rounded-full border border-line px-3 py-1 text-[13px] text-fg-2 hover:border-line-3 hover:text-fg">
              {t.name} for {formatUsd(t.priceUsd)}
            </li>
          ))}
        </ul>
      </section>

      <section className="flex max-w-3xl flex-col gap-3">
        <h2 className="text-xl">Questions</h2>
        <div className="flex flex-col divide-y divide-line rounded-lg border border-line">
          {FAQ.map((f) => (
            <Disclosure
              key={f.q}
              className="px-4 py-3 hover:bg-hover"
              chevron={false}
              summaryClassName="justify-between gap-3 text-[14px] font-medium"
              summary={
                <>
                  {f.q}
                  <span aria-hidden="true" className="text-fg-3 transition-transform group-data-[open]/disclosure:rotate-45">+</span>
                </>
              }
            >
              <p className="mt-2 text-[13px] leading-relaxed text-fg-2">{f.a}</p>
            </Disclosure>
          ))}
        </div>
      </section>

      <div className="flex flex-wrap items-center gap-3">
        <PrimaryCta />
        <p className="text-[13px] text-fg-3">We&apos;ll show you climbOS on your own website.</p>
      </div>

      <p className="text-xs text-fg-3">
        {PRICES_ARE_PLACEHOLDERS
          ? "Prices and credit amounts are placeholders while we finalise them with early customers, and will change before launch. "
          : ""}
        Prices are in US dollars. Any sales tax or VAT is added to your invoice.
      </p>
    </div>
  );
}
