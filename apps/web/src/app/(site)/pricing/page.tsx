import type { Metadata } from "next";
import { ButtonLink, Eyebrow } from "@/components/ui";

export const metadata: Metadata = { title: "Pricing" };

export default function Pricing() {
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-14 sm:px-6">
      <Eyebrow>Pricing</Eyebrow>
      <h1 className="text-3xl">Monthly plans with credits included</h1>
      <p className="text-lg text-fg-2">
        Each plan includes a monthly allowance of credits. Credits pay for the AI work and the paid data Climbos uses
        for you, such as keyword data and verified emails. You can top up at any time, or use your own AI provider key
        and pay no credits for AI.
      </p>
      <div className="rounded-lg border border-line bg-surface p-5">
        <h2 className="text-[15px]">Prices are being finalised</h2>
        <p className="mt-2 text-sm text-fg-2">
          We set prices once early customers have used Climbos and we know the real cost of the work. Sign up to try it
          free while we do.
        </p>
      </div>
      <div><ButtonLink href="/sign-in">Start free</ButtonLink></div>
    </div>
  );
}
