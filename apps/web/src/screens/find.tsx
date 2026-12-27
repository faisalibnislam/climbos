"use client";
// The sidebar's search. ⌘K puts the cursor in it from any page.
import { useRouter } from "next/navigation";
import { Field, Icon } from "@/ui/kit";
import { spends, useApp } from "./app";

export const askHref = (q: string) => `/app/search?q=${encodeURIComponent(q.trim())}`;

/** Typing filters the websites at once. Enter asks climbOS, which searches reports, findings and visitors on the team's credit, so viewers only filter. */
export function SmartFind({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const router = useRouter(), asks = spends(useApp().role), q = value.trim(), ask = () => { if (asks && q.length >= 2) router.push(askHref(q)); };
  return (
    <div className="flex flex-col gap-1">
      <div className="relative">
        <Icon name="magnifying-glass" size={13} className="pointer-events-none absolute left-2.5 top-2.5 text-fg-3" />
        <Field label={asks ? "Find a website, or ask a question" : "Find a website"} placeholder={asks ? "Find or ask" : "Find a website"} value={value} onChange={onChange} className="!border-line-2 !pl-8 !pr-8 placeholder:text-fg-2"
          onKeyDown={(e) => { if (e.key === "Escape") onChange(""); else if (e.key === "Enter") { e.preventDefault(); ask(); } }} />
        {value && <button type="button" aria-label="Clear search" onClick={() => onChange("")} className="absolute right-1.5 top-1.5 grid size-5 place-items-center rounded-tiny text-fg-2 after:absolute after:-inset-1.5 hover:bg-hover"><Icon name="xmark" size={11} /></button>}
      </div>
      {asks && q.length >= 2 && <button type="button" onClick={ask} className="flex h-8 items-center gap-2 rounded-control px-2.5 text-left text-ui text-fg-2 hover:bg-hover hover:text-fg"><Icon name="sparkles" size={13} className="text-sage" /><span className="min-w-0 flex-1 truncate">Ask about “{q}”</span><kbd className="text-caption text-fg-3">↵</kbd></button>}
    </div>
  );
}
