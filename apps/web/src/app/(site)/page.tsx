import type { Metadata } from "next";
import { ProductDemo } from "@/components/site/demos";
import { HeroFragments, HeroHeadline } from "@/components/site/hero-headline";

export const metadata: Metadata = {
  title: { absolute: "climbOS: outbound sales for small teams, in one Mac app" },
  description:
    "Search 137 million people, email them from your own inbox and turn every reply into a deal. Nothing sends until an owner approves it. An invite-only beta for Mac.",
};

// Every claim below is in the shipped Mac app (HANDOFF.md, docs/gaps-2026-12.md). The Directory figure is the
// owner's Directory as measured in docs/directory-speed-2026-12.md (137.4M people). Not claimed on purpose: landing
// page publishing, journeys, social posting, ads, warm-up, open tracking, store and Google data.

const wrap = "mx-auto w-full max-w-[64rem] px-5 sm:px-8";
/** The examples are wider than the text, so the full Leads screen has room. */
const wide = "mx-auto w-full max-w-[76rem] px-5 sm:px-8";

export default function Home() {
  return (
    <div className="overflow-x-clip">
      {/* Hero: deep green into lime into white, the headline typing itself, the first example rising out of it. */}
      <section
        aria-labelledby="hero-title"
        className="relative isolate bg-[linear-gradient(180deg,var(--lime-ink)_0%,var(--pine)_34%,#5f7f3a_54%,var(--leaf)_68%,var(--lime)_80%,#fff_96%)]"
      >
        <HeroFragments />
        <div className={`${wrap} flex flex-col items-center gap-8 pb-80 text-center pt-6 sm:pt-10 lg:pb-[28rem] lg:pt-12`}>
          <HeroHeadline id="hero-title" />
        </div>
      </section>

      {/* The product window, rising into the hero: it opens on Leads and can be clicked through. */}
      <section id="product" aria-label="climbOS, screen by screen" className="relative -mt-64 scroll-mt-6 lg:-mt-[24rem]">
        <div className={wide}>
          <ProductDemo />
        </div>
      </section>

      {/* Fades the white page into the footer's deep green. */}
      <div
        aria-hidden="true"
        className="h-72 bg-[linear-gradient(180deg,#fff_0%,var(--lime)_40%,var(--leaf)_58%,#5f7f3a_74%,var(--pine)_88%,var(--lime-ink)_100%)]"
      />
    </div>
  );
}
