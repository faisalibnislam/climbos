"use client";

import { useParams, usePathname } from "next/navigation";
import { LinkTabs } from "@/components/ui/link-tabs";

// Nine tabs. The Directory and Import are ways to find leads, so Find stays
// lit there; Scoring and Duplicates are Companies actions, so Companies does.
// Opportunities, Signals, Intent and Tenders are the intelligence views.
const TABS: { href: string; label: string; also?: string[] }[] = [
  { href: "", label: "Find", also: ["/directory", "/import"] },
  { href: "/companies", label: "Companies", also: ["/settings", "/duplicates"] },
  { href: "/opportunities", label: "Opportunities" },
  { href: "/signals", label: "Signals" },
  { href: "/intent", label: "Intent" },
  { href: "/tenders", label: "Tenders" },
  { href: "/contacts", label: "People" },
  { href: "/lists", label: "Lists" },
  { href: "/pipeline", label: "Pipeline" },
];

/** The Leads tabs, flush on the page header's divider. On phones they scroll sideways with an edge fade. */
export function LeadsTabs() {
  const { slug } = useParams<{ slug: string }>();
  const path = usePathname();
  const base = `/app/${slug}/leads`;
  const on = (p: string) => path === base + p || path.startsWith(`${base}${p}/`);
  return (
    <LinkTabs
      aria-label="Leads"
      items={TABS.map((t) => ({
        href: base + t.href,
        label: t.label,
        active: t.href === "" ? path === base || (t.also ?? []).some(on) : on(t.href) || (t.also ?? []).some(on),
      }))}
    />
  );
}
