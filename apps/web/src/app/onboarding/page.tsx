import type { Metadata } from "next";
import { Suspense } from "react";
import { Logo } from "@/components/ui";
import { TIME_ZONES } from "@/lib/business-profile";
import { myTeamRole } from "@/lib/workspaces";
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
        <Suspense fallback={null}>
          <FormOrAsk />
        </Suspense>
      </div>
    </main>
  );
}

/** Owners and Admins create workspaces; a Member with none yet is told whom to ask. */
async function FormOrAsk() {
  if ((await myTeamRole()) === "member") {
    return (
      <p className="rounded-card border border-line bg-surface p-4 text-body text-fg-2">
        Your team hasn&apos;t set up a workspace yet. An Owner or Admin creates workspaces; once they do, you&apos;ll find it here.
      </p>
    );
  }
  return <OnboardingForm timeZones={TIME_ZONES} />;
}
