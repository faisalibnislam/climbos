import type { Metadata } from "next";
import { Card, Eyebrow } from "@/components/ui";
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
    <div className="mx-auto grid w-full max-w-6xl gap-10 px-4 py-14 sm:px-6 lg:grid-cols-[1fr_1.15fr] lg:gap-14 lg:py-20">
      <div className="flex flex-col gap-5">
        <Eyebrow>Request a demo</Eyebrow>
        <h1 className="text-3xl leading-tight sm:text-4xl">See climbOS on your own business</h1>
        <p className="text-[16px] leading-relaxed text-fg-2">
          climbOS is invite-only while we work closely with our first businesses. Tell us a little about yours and
          we&apos;ll show you around in a short call.
        </p>
        <ul className="flex flex-col gap-2.5">
          {POINTS.map((p) => (
            <li key={p} className="flex gap-2.5 text-[14px]">
              <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-lime-soft text-sage">
                <IconCheck />
              </span>
              {p}
            </li>
          ))}
        </ul>
        <p className="text-[13px] text-fg-2">
          Already invited? <a href="/sign-in" className="text-fg-2 underline">Sign in</a> with the Google account we invited.
        </p>
      </div>
      <Card className="relative p-5 sm:p-6">
        <DemoForm />
      </Card>
    </div>
  );
}
