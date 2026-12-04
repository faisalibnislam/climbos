"use client";

import Link from "next/link";
import { useParams, usePathname } from "next/navigation";
import { IconAsk, IconBell, IconBoxArchive, IconCalendar, IconChart, IconChat, IconChevronRight, IconCircleCheck, IconCoins, IconFlask, IconHome, IconInbox, IconLayout, IconMail, IconMegaphone, IconSend, IconSpark, IconTarget, IconTrend, IconUsers } from "@/components/icons";
import { FOLDABLE_GROUPS } from "@/lib/sidebar-state";
import { useSidebar } from "./sidebar-frame";
import { SideTip } from "./sidebar-tooltip";

export type NavItem = { href: string; label: string; icon: typeof IconHome; keywords?: string };
export type NavSection = { label: string | null; items: NavItem[] };

// Billing, Team, Business profile and Connected accounts live in Settings
// (the account menu at the bottom); see lib/settings-routes.ts.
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
      { href: "/leads", label: "Leads", icon: IconTarget, keywords: "companies contacts people pipeline crm prospects" },
      { href: "/outreach", label: "Outreach", icon: IconSend, keywords: "cold email campaigns sequences unibox replies mailboxes warm-up deliverability" },
      { href: "/plan", label: "Growth plan", icon: IconSpark, keywords: "audit seo site" },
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
    ],
  },
  {
    label: "Workspace",
    items: [
      { href: "/tasks", label: "My tasks", icon: IconCircleCheck, keywords: "tasks to-do todo reminders follow-ups due overdue" },
      { href: "/approvals", label: "Approvals", icon: IconInbox, keywords: "inbox pending" },
      { href: "/notifications", label: "Notifications", icon: IconBell, keywords: "alerts" },
      { href: "/trash", label: "Trash", icon: IconBoxArchive, keywords: "deleted restore undo bin recycle" },
    ],
  },
];

export function isActive(path: string, base: string, href: string) {
  const to = base + href;
  return href === "" ? path === base : path === to || path.startsWith(`${to}/`);
}

const foldable = (label: string | null) => (FOLDABLE_GROUPS as readonly string[]).includes(label ?? "");

/** The workspace nav. Needs no data (the slug comes from the URL), so it shows before the sidebar's data arrives. */
export function NavLinks({ slug: given }: { slug?: string }) {
  const params = useParams<{ slug?: string }>();
  const slug = given ?? (typeof params?.slug === "string" ? params.slug : "");
  const path = usePathname();
  const { compact, folded, toggleGroup } = useSidebar();
  const base = `/app/${slug}`;
  return (
    <nav aria-label="Workspace" className={`flex flex-col ${compact ? "items-center gap-2" : "gap-3"}`}>
      {NAV_SECTIONS.map((section, si) => {
        const key = section.label ?? "top";
        const isFolded = !compact && foldable(section.label) && folded.includes(section.label!);
        const groupId = `nav-group-${key.toLowerCase()}`;
        // A folded group still shows the page you're on.
        const items = isFolded ? section.items.filter((i) => isActive(path, base, i.href)) : section.items;
        return (
          <div key={key} className={`flex flex-col gap-0.5 ${compact ? "items-center" : ""}`}>
            {compact ? (
              si > 0 ? <div aria-hidden="true" className="mb-1.5 h-px w-6 bg-line-2" /> : null
            ) : section.label && foldable(section.label) ? (
              <button
                type="button"
                onClick={() => toggleGroup(section.label!)}
                aria-expanded={!isFolded}
                aria-controls={groupId}
                className="group/fold flex h-6 items-center gap-1 rounded-chip px-2.5 text-left text-caption text-fg-2 hover:text-fg"
              >
                {section.label}
                <IconChevronRight
                  width={11}
                  height={11}
                  className={`transition-transform duration-150 ${isFolded ? "opacity-100" : "rotate-90 opacity-0 group-hover/fold:opacity-100 group-focus-visible/fold:opacity-100"}`}
                />
              </button>
            ) : section.label ? (
              <p className="px-2.5 pb-0.5 text-caption text-fg-2">{section.label}</p>
            ) : null}
            <div id={groupId} className={`flex flex-col gap-0.5 ${compact ? "items-center" : ""}`}>
              {items.map(({ href, label, icon: Icon }) => {
                const active = isActive(path, base, href);
                const cls = active ? "bg-surface font-medium text-fg shadow-xs ring-1 ring-line" : "text-fg-2 hover:bg-hover hover:text-fg";
                return (
                  <SideTip key={label} enabled={compact} label={label}>
                    <Link
                      href={base + href}
                      prefetch
                      aria-current={active ? "page" : undefined}
                      aria-label={compact ? label : undefined}
                      className={`flex h-8 shrink-0 items-center rounded-chip text-ui ${compact ? "w-8 justify-center" : "gap-2 px-2.5"} ${cls}`}
                    >
                      <Icon className={active ? "text-sage" : ""} />
                      {compact ? null : label}
                    </Link>
                  </SideTip>
                );
              })}
            </div>
          </div>
        );
      })}
    </nav>
  );
}
