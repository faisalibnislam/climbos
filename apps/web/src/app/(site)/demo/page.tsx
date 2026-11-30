import type { Metadata } from "next";
import Link from "next/link";
import { IconCheck } from "@/components/icons";
import { DemoForm } from "./demo-form";

export const metadata: Metadata = {
  title: "Request a demo",
  description: "See climbOS on your own business. We set up a workspace for you and walk you through your growth plan.",
};

const POINTS = [
  "A live audit of your own website, with the fixes ranked by likely impact",
  "Leads that fit your business, and how outreach works from your own mailbox",
  "Your first growth plan, set up in a workspace you can keep using",
];

export default function Demo() {
  return (
    <div className="mx-auto grid w-full max-w-6xl items-start gap-10 px-4 py-14 sm:px-6 lg:grid-cols-[1fr_1.15fr] lg:gap-16 lg:py-20">
      <div className="flex flex-col gap-5">
        <h1 className="text-site-headline">See climbOS on your own business</h1>
        <p className="max-w-[52ch] text-body text-fg-2">
          climbOS is invite-only while we work closely with our first businesses. Tell us a little about yours and we&apos;ll show you around in a short call.
        </p>
        <ul className="flex flex-col gap-3">
          {POINTS.map((p) => (
            <li key={p} className="flex items-start gap-2 text-body">
              <IconCheck className="mt-1 shrink-0 text-sage" />
              {p}
            </li>
          ))}
        </ul>
        <p className="text-ui text-fg-2">
          Already invited?{" "}
          <Link href="/sign-in" className="font-medium text-fg underline underline-offset-2 hover:text-sage">
            Sign in
          </Link>{" "}
          with the Google account we invited.
        </p>
      </div>
      <div className="relative rounded-panel border border-line bg-surface p-5 shadow-sm sm:p-6">
        <DemoForm />
      </div>
    </div>
  );
}
