"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { IconCalendar, IconChart, IconChat, IconLayout, IconCoins, IconFlask, IconGlobe, IconHome, IconInbox, IconMail, IconSettings, IconSpark, IconTarget, IconTrend, IconUsers } from "@/components/icons";
import { IconAsk, IconBellLine, IconCard, IconCompass, IconMegaphone } from "./nav-icons";

export type NavItem = { href: string; label: string; icon: typeof IconHome; keywords?: string };
export type NavSection = { label: string | null; items: NavItem[] };

// Some of these pages are still being built; the links are here so the nav
// doesn't have to change again when they land.
export const NAV_SECTIONS: NavSection[] = [
  {
    label: null,
    items: [
      { href: "", label: "Overview", icon: IconHome, keywords: "home dashboard" },
      { href: "/ask", label: "Ask climbOS", icon: IconAsk, keywords: "advice advisor help problem question recommendations what should i do" },
    ],
  },
  {
    label: "Grow",
    items: [
      { href: "/plan", label: "Growth plan", icon: IconSpark, keywords: "audit seo site" },
      { href: "/leads", label: "Leads", icon: IconTarget, keywords: "companies contacts people pipeline crm prospects" },
      { href: "/partners", label: "Partners", icon: IconUsers, keywords: "creators affiliates influencers" },
      { href: "/ads", label: "Ads", icon: IconMegaphone, keywords: "meta google campaigns spend" },
    ],
  },
  {
    label: "Engage",
    items: [
      { href: "/journeys", label: "Journeys", icon: IconMail, keywords: "email follow-up automation review requests" },
      { href: "/calendar", label: "Content", icon: IconCalendar, keywords: "calendar social posts" },
      { href: "/pages", label: "Landing pages", icon: IconLayout, keywords: "forms puck" },
    ],
  },
  {
    label: "Understand",
    items: [
      { href: "/measure", label: "Measure", icon: IconChart, keywords: "analytics search console traffic" },
      { href: "/money", label: "Money", icon: IconCoins, keywords: "revenue store shopify stripe" },
      { href: "/forecast", label: "Forecast", icon: IconTrend, keywords: "scenario prediction" },
      { href: "/insights", label: "Customer insights", icon: IconChat, keywords: "feedback reviews segments livoform" },
      { href: "/experiments", label: "Experiments", icon: IconFlask, keywords: "a/b tests" },
      { href: "/strategist", label: "Strategist", icon: IconCompass, keywords: "ai advice" },
    ],
  },
  {
    label: "Workspace",
    items: [
      { href: "/approvals", label: "Approvals", icon: IconInbox, keywords: "inbox pending" },
      { href: "/notifications", label: "Notifications", icon: IconBellLine, keywords: "alerts" },
      { href: "/billing", label: "Billing", icon: IconCard, keywords: "plan credits invoices" },
      { href: "/team", label: "Team", icon: IconUsers, keywords: "members invite" },
      { href: "/settings", label: "Business profile", icon: IconSettings, keywords: "settings" },
      { href: "/connections", label: "Connected accounts", icon: IconGlobe, keywords: "connections integrations accounts social store ads google" },
    ],
  },
];

export function isActive(path: string, base: string, href: string) {
  const to = base + href;
  return href === "" ? path === base : path === to || path.startsWith(`${to}/`);
}

export function NavLinks({ slug }: { slug: string }) {
  const path = usePathname();
  const base = `/app/${slug}`;
  return (
    <nav aria-label="Workspace" className="flex flex-col gap-3">
      {NAV_SECTIONS.map((section) => (
        <div key={section.label ?? "top"} className="flex flex-col gap-0.5">
          {section.label ? <p className="px-2.5 pb-0.5 text-[11px] font-medium text-fg-3">{section.label}</p> : null}
          {section.items.map(({ href, label, icon: Icon }) => {
            const active = isActive(path, base, href);
            return (
              <Link
                key={label}
                href={base + href}
                prefetch
                aria-current={active ? "page" : undefined}
                className={`flex h-8 shrink-0 items-center gap-2 rounded-md px-2.5 text-[13px] ${
                  active ? "bg-surface font-medium text-fg shadow-xs ring-1 ring-line" : "text-fg-2 hover:bg-hover hover:text-fg"
                }`}
              >
                <Icon className={active ? "text-sage" : ""} /> {label}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
