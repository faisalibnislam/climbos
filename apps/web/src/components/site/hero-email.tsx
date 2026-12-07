"use client";

import type { FormEvent } from "react";
import { IconArrowRight } from "@/components/icons";

// The hero's work-email field. It doesn't send anything: it carries the address down to the
// Request a demo form (#demo), fills that form's email and moves focus to the first empty field.
// Without JavaScript the form's action still jumps to #demo.
export function HeroEmail() {
  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const email = new FormData(e.currentTarget).get("hero_email")?.toString().trim() ?? "";
    const demo = document.getElementById("demo");
    const form = demo?.querySelector("form");
    const target = form?.querySelector<HTMLInputElement>('input[name="email"]');
    if (target && email) target.value = email;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    demo?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    const next = form?.querySelector<HTMLInputElement>('input[name="name"]') ?? target;
    next?.focus({ preventScroll: true });
    history.replaceState(null, "", "#demo");
  }

  return (
    <form action="#demo" onSubmit={onSubmit} className="flex w-full max-w-md overflow-hidden rounded-control bg-surface shadow-[0_0_0_1px_var(--line-3)] focus-within:shadow-[0_0_0_2px_var(--leaf)]">
      <label htmlFor="hero-email" className="sr-only">
        Work email
      </label>
      <input
        id="hero-email"
        name="hero_email"
        type="email"
        autoComplete="email"
        placeholder="Your work email"
        className="h-12 min-w-0 flex-1 bg-transparent px-4 text-body text-fg placeholder:text-fg-3 focus:outline-none"
      />
      <button
        type="submit"
        className="inline-flex h-12 shrink-0 items-center gap-2 bg-lime px-5 text-ui font-medium text-lime-ink transition-colors duration-150 hover:bg-lime-hover focus-visible:outline-offset-[-4px] focus-visible:outline-lime-ink"
      >
        Request a demo <IconArrowRight />
      </button>
    </form>
  );
}
