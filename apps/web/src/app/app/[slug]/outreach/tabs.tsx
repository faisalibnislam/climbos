"use client";

import { useParams, usePathname } from "next/navigation";
import { LinkTabs } from "@/components/ui/tabs";

const TABS = [
  { href: "/campaigns", label: "Campaigns" },
  { href: "/unibox", label: "Unibox" },
  { href: "/mailboxes", label: "Mailboxes" },
  { href: "/deliverability", label: "Deliverability" },
];

/** Campaigns, Unibox, Mailboxes and Deliverability, attached to the page header. */
export function OutreachTabs() {
  const { slug } = useParams<{ slug: string }>();
  const path = usePathname();
  const base = `/app/${slug}/outreach`;
  return <LinkTabs aria-label="Outreach" items={TABS.map((t) => ({ href: base + t.href, label: t.label, active: path.startsWith(base + t.href) }))} />;
}
