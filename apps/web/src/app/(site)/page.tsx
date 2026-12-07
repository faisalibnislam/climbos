import type { Metadata } from "next";
import { IconArrowRight } from "@/components/icons";
import { DemoPanel } from "@/components/site/demo-panel";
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
          <div className="flex flex-wrap items-center justify-center gap-2">
            <a href="#demo" className="inline-flex h-10 items-center rounded-control bg-lime px-4 text-ui font-medium text-lime-ink hover:bg-lime-hover active:scale-[0.97]">
              Request a demo
            </a>
            <a
              href="#product"
              className="inline-flex h-10 items-center gap-1.5 rounded-control bg-white/10 px-4 text-ui font-medium text-white hover:bg-white/15 active:scale-[0.97]"
            >
              See it work <IconArrowRight />
            </a>
          </div>
        </div>
      </section>

      {/* The product window, rising into the hero: it opens on Leads and can be clicked through. */}
      <section id="product" aria-label="climbOS, screen by screen" className="relative -mt-64 scroll-mt-6 lg:-mt-[24rem]">
        <div className={wide}>
          <ProductDemo />
        </div>
      </section>

      <section
        id="demo"
        aria-labelledby="demo-title"
        className="scroll-mt-6 bg-[linear-gradient(180deg,#fff_0%,#fff_22%,var(--lime)_48%,var(--leaf)_62%,#5f7f3a_76%,var(--pine)_88%,var(--lime-ink)_100%)]"
      >
        <div className={`${wrap} flex max-w-[44rem] flex-col items-stretch gap-10 pb-40 pt-20 lg:pb-56 lg:pt-28`}>
          <div className="flex flex-col items-center gap-4 text-center">
            <h2 id="demo-title" className="font-display text-site-display text-lime-ink">
              See it with your own customers
            </h2>
            <p className="text-site-lede text-fg-2 sm:whitespace-nowrap">climbOS is an invite-only beta. A short call, then we set it up with your team.</p>
          </div>
          <DemoPanel />
        </div>
      </section>
    </div>
  );
}
