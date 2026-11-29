import type { Metadata } from "next";
import { Logo } from "@/components/ui";
import { TIME_ZONES } from "@/lib/business-profile";
import { OnboardingForm } from "./form";

export const metadata: Metadata = { title: "Set up your workspace" };

export default function Onboarding() {
  return (
    <main className="flex flex-1 items-start justify-center bg-shell px-4 py-14">
      <div className="flex w-full max-w-lg flex-col gap-6">
        <Logo href="/app" />
        <div className="flex flex-col gap-1.5">
          <h1 className="text-2xl tracking-tight">Tell us about your business</h1>
          <p className="text-[13px] text-fg-2">
            A few answers are enough to start. climbOS uses them to pick what matters for your kind of business. You can
            change everything later.
          </p>
        </div>
        <OnboardingForm timeZones={TIME_ZONES} />
      </div>
    </main>
  );
}
