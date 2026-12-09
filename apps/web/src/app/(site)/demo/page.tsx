import type { Metadata } from "next";
import { IconCheck } from "@/components/icons";
import { DemoPanel } from "@/components/site/demo-panel";

export const metadata: Metadata = {
  title: "Request a demo",
  description: "See climbOS with your own market: finding leads, writing outreach and approving it before it goes out.",
};

const POINTS = [
  "Find people who fit your customers, with emails checked before you write",
  "A first campaign drafted with you, waiting for an owner's approval",
  "How the app runs on your team's Macs and keeps them in sync",
];

export default function Demo() {
  return (
    <div className="mx-auto grid w-full max-w-6xl items-start gap-10 px-4 py-14 sm:px-6 lg:grid-cols-[1fr_1.15fr] lg:gap-16 lg:py-20">
      <div className="flex flex-col gap-5">
        <h1 className="font-display text-site-display text-fg">See climbOS with your own market</h1>
        <p className="max-w-[52ch] text-body text-fg-2">
          climbOS is an invite-only beta. Tell us about your team and we&apos;ll show you around in a short call, then set it up with you.
        </p>
        <ul className="flex flex-col gap-3">
          {POINTS.map((p) => (
            <li key={p} className="flex items-start gap-2 text-body">
              <IconCheck className="mt-1 shrink-0 text-sage" />
              {p}
            </li>
          ))}
        </ul>
        <p className="text-ui text-fg-2">Already invited? Open climbOS on your Mac and sign in with the Google account we invited.</p>
      </div>
      <DemoPanel />
    </div>
  );
}
