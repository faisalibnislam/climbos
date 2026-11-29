import type { Metadata } from "next";
import { ButtonLink, Card, Eyebrow } from "@/components/ui";
import { PLANS, PRICES_ARE_PLACEHOLDERS, TOPUP_PACKS, formatCredits, formatUsd } from "@/lib/plans";

export const metadata: Metadata = { title: "Pricing" };

export default function Pricing() {
  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-8 px-4 py-14 sm:px-6">
      <div className="flex max-w-3xl flex-col gap-4">
        <Eyebrow>Pricing</Eyebrow>
        <h1 className="text-3xl">Monthly plans with credits included</h1>
        <p className="text-lg text-fg-2">
          Each plan includes a monthly allowance of credits. Credits pay for the AI work and the paid data climbOS uses
          for you, such as keyword data and verified emails. You can top up at any time, or use your own AI provider key
          and pay no credits for AI.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {PLANS.map((p) => (
          <Card key={p.id} className="flex flex-col gap-3 p-4">
            <p className="text-[15px] font-medium">{p.name}</p>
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
          </Card>
        ))}
      </div>

      <div className="flex flex-col gap-2">
        <h2 className="text-[15px]">Credit top-ups</h2>
        <p className="text-[13px] text-fg-2">
          {TOPUP_PACKS.map((t) => `${t.name} for ${formatUsd(t.priceUsd)}`).join(" · ")}
        </p>
      </div>

      <div><ButtonLink href="/sign-in">Start free</ButtonLink></div>

      <p className="text-xs text-fg-3">
        {PRICES_ARE_PLACEHOLDERS
          ? "Prices and credit amounts are placeholders while we finalise them with early customers, and will change before launch. "
          : ""}
        Prices are in US dollars and exclude sales tax or VAT. Polar, our merchant of record, handles payments and tax.
      </p>
    </div>
  );
}
