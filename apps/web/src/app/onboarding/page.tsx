import type { Metadata } from "next";
import { Logo } from "@/components/ui";
import { TIME_ZONES } from "@/lib/business-profile";
import { OnboardingForm } from "./form";

export const metadata: Metadata = { title: "Set up your workspace" };

export default function Onboarding() {
  return (
    <main className="flex flex-1 justify-center bg-shell px-4 py-8 sm:py-10">
      <div className="flex w-full max-w-form flex-col gap-6">
        <Logo href="/app" />
        <div className="flex flex-col gap-1">
          <h1 className="text-page-title">Tell us about your business</h1>
          <p className="text-body text-fg-2">A few answers are enough to start. You can change everything later.</p>
        </div>
        <OnboardingForm timeZones={TIME_ZONES} />
      </div>
    </main>
  );
}
