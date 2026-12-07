"use client";

import Image from "next/image";
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { IconCheck } from "@/components/icons";

export type TourStep = {
  key: string;
  tab: string;
  icon: ReactNode;
  title: string;
  body: string;
  points: { lead: string; text: string }[];
  shot: { src: string; alt: string; width: number; height: number };
};

// The product tour: one tab per step of the work, each with what you can do and the real screen.
// Tabs follow the WAI-ARIA pattern: arrow keys, Home and End move between them.
export function ProductTour({ steps }: { steps: TourStep[] }) {
  const [active, setActive] = useState(0);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const base = useId();

  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    const last = steps.length - 1;
    const next =
      e.key === "ArrowRight" ? (active === last ? 0 : active + 1)
      : e.key === "ArrowLeft" ? (active === 0 ? last : active - 1)
      : e.key === "Home" ? 0
      : e.key === "End" ? last
      : null;
    if (next === null) return;
    e.preventDefault();
    setActive(next);
    tabs.current[next]?.focus();
  }

  return (
    <div className="flex flex-col gap-8 lg:gap-12">
      <div role="tablist" aria-label="Product tour" onKeyDown={onKey} className="-mx-5 flex gap-1 overflow-x-auto px-5 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:justify-center sm:px-0">
        {steps.map((s, i) => {
          const on = i === active;
          return (
            <button
              key={s.key}
              ref={(el) => {
                tabs.current[i] = el;
              }}
              id={`${base}-tab-${s.key}`}
              role="tab"
              type="button"
              aria-selected={on}
              aria-controls={`${base}-panel-${s.key}`}
              tabIndex={on ? 0 : -1}
              onClick={() => setActive(i)}
              className={`inline-flex h-11 shrink-0 items-center gap-2 rounded-control px-4 text-ui font-medium transition-colors duration-150 ${
                on ? "bg-lime-ink text-lime dark:bg-lime dark:text-lime-ink" : "text-fg-2 hover:bg-hover hover:text-fg"
              }`}
            >
              <span aria-hidden className="tnum text-meta opacity-60">
                {String(i + 1).padStart(2, "0")}
              </span>
              {s.tab}
            </button>
          );
        })}
      </div>

      {steps.map((s, i) => (
        <div
          key={s.key}
          id={`${base}-panel-${s.key}`}
          role="tabpanel"
          aria-labelledby={`${base}-tab-${s.key}`}
          hidden={i !== active}
          className="grid items-center gap-8 lg:grid-cols-[minmax(0,4fr)_minmax(0,7fr)] lg:gap-14"
        >
          <div className="flex flex-col gap-5">
            <span className="grid size-11 place-items-center rounded-control bg-lime text-lime-ink">{s.icon}</span>
            <h3 className="text-site-headline text-pine">{s.title}</h3>
            <p className="text-site-lede text-fg-2">{s.body}</p>
            <ul className="flex flex-col gap-3 border-t border-line-2 pt-5">
              {s.points.map((p) => (
                <li key={p.lead} className="flex items-start gap-3 text-body">
                  <IconCheck className="mt-1 shrink-0 text-sage" />
                  <span>
                    <span className="font-semibold text-fg">{p.lead}.</span> <span className="text-fg-2">{p.text}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
          {/* The window on a soft green stage, cut off at the stage's right and bottom edges. */}
          <div className="relative aspect-[4/3] overflow-hidden rounded-panel bg-lime-soft">
            <Image
              src={s.shot.src}
              alt={s.shot.alt}
              width={s.shot.width}
              height={s.shot.height}
              sizes="(min-width: 1024px) 960px, 125vw"
              priority={i === 0}
              className="absolute left-[6%] top-[8%] h-auto w-[125%] max-w-none drop-shadow-[0_16px_40px_rgb(22_24_21/0.18)]"
            />
          </div>
        </div>
      ))}
    </div>
  );
}
