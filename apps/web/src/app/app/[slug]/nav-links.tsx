"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { IconCalendar, IconChart, IconChat, IconLayout, IconCoins, IconFlask, IconHome, IconInbox, IconMail, IconSettings, IconSpark, IconTarget, IconTrend, IconUsers } from "@/components/icons";

type Item = { href: string; label: string; icon: typeof IconHome; soon?: boolean };

const items: Item[] = [
  { href: "", label: "Overview", icon: IconHome },
  { href: "/plan", label: "Growth plan", icon: IconSpark },
  { href: "/measure", label: "Measure", icon: IconChart },
  { href: "/money", label: "Money", icon: IconCoins },
  { href: "/forecast", label: "Forecast", icon: IconTrend },
  { href: "/leads", label: "Leads", icon: IconTarget },
  { href: "/partners", label: "Partners", icon: IconUsers },
  { href: "/journeys", label: "Journeys", icon: IconMail },
  { href: "/calendar", label: "Content", icon: IconCalendar },
  { href: "/pages", label: "Landing pages", icon: IconLayout },
  { href: "/insights", label: "Customer insights", icon: IconChat },
  { href: "/experiments", label: "Experiments", icon: IconFlask },
  { href: "/approvals", label: "Approvals", icon: IconInbox },
  { href: "/team", label: "Team", icon: IconUsers },
  { href: "/settings", label: "Business profile", icon: IconSettings },
];

export function NavLinks({ slug }: { slug: string }) {
  const path = usePathname();
  const base = `/app/${slug}`;
  return (
    <nav className="flex flex-col gap-0.5">
      {items.map(({ href, label, icon: Icon, soon }) => {
        const to = base + href;
        const active = href === "" ? path === base : path.startsWith(to);
        if (soon) {
          return (
            <span key={label} className="flex h-8 items-center gap-2 rounded-md px-2.5 text-[13px] text-fg-3" title="Arrives in slice 2">
              <Icon /> {label}
              <span className="ml-auto rounded-full bg-hover px-1.5 text-[10px] font-medium">Soon</span>
            </span>
          );
        }
        return (
          <Link
            key={label}
            href={to}
            prefetch
            className={`flex h-8 items-center gap-2 rounded-md px-2.5 text-[13px] ${
              active ? "bg-surface font-medium text-fg shadow-xs ring-1 ring-line" : "text-fg-2 hover:bg-hover hover:text-fg"
            }`}
          >
            <Icon className={active ? "text-sage" : ""} /> {label}
          </Link>
        );
      })}
    </nav>
  );
}
