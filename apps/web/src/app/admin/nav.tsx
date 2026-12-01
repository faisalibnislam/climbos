"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ComponentType, SVGProps } from "react";
import { IconArrowUpRight, IconBoxArchive, IconBuilding, IconChart, IconDatabase, IconGlobe, IconHome, IconInbox, IconKey, IconLaptop, IconList, IconMicrochip, IconPlug, IconSend, IconServer, IconSettings, IconShieldCheck, IconUsers } from "@/components/icons";
import { LinkTabs } from "@/components/ui/link-tabs";
import { CLIMBOS_LOCAL } from "@/lib/supabase/env";

type NavItem = { href: string; label: string; icon: ComponentType<SVGProps<SVGSVGElement>> };

/** Every page of the console, in sidebar order. Add a page by adding one line. */
export const ADMIN_NAV: NavItem[] = [
  { href: "/admin", label: "Overview", icon: IconHome },
  { href: "/admin/demo-requests", label: "Demo requests", icon: IconInbox },
  { href: "/admin/users", label: "Users", icon: IconUsers },
  { href: "/admin/workspaces", label: "Workspaces", icon: IconBuilding },
  { href: "/admin/directory", label: "Directory", icon: IconDatabase },
  { href: "/admin/keys", label: "API keys", icon: IconKey },
  { href: "/admin/status", label: "Platform status", icon: IconChart },
  { href: "/admin/outreach-engine", label: "Outreach engine", icon: IconServer },
  { href: "/admin/outreach", label: "Managed sending", icon: IconSend },
  { href: "/admin/settings", label: "Settings", icon: IconSettings },
  { href: "/admin/audit", label: "Audit log", icon: IconList },
  // People and roles live in Settings › Team; this opens it.
  { href: "/admin/admins", label: "Team", icon: IconShieldCheck },
  // The Mac app only: data management (docs/Plan.md 10.20) and the team's Macs.
  ...(CLIMBOS_LOCAL
    ? [
        { href: "/admin/data", label: "Data", icon: IconBoxArchive },
        { href: "/admin/devices", label: "Devices", icon: IconLaptop },
        // The local AI models on this Mac and the team's Macs: versions, updates, rollback, per-feature models.
        { href: "/admin/models", label: "Local AI models", icon: IconMicrochip },
        // First-party website intent (docs/site-intent.md): the team's sites, their snippet and consent.
        { href: "/admin/websites", label: "Websites", icon: IconGlobe },
        // Every source climbOS reads: status, use and cost this month, switches, keys and caps (intelligence step 5).
        { href: "/admin/sources", label: "Data sources", icon: IconPlug },
      ]
    : []),
];

function useActive() {
  const path = usePathname();
  return (href: string) => (href === "/admin" ? path === "/admin" : path === href || path.startsWith(`${href}/`));
}

export function AdminNav() {
  const isActive = useActive();
  return (
    <nav aria-label="Admin" className="flex flex-col gap-0.5">
      {ADMIN_NAV.map(({ href, label, icon: Icon }) => {
        const active = isActive(href);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={`flex h-8 items-center gap-2 rounded-control px-2.5 text-ui ${
              active ? "bg-surface font-medium text-fg shadow-xs ring-1 ring-line" : "text-fg-2 hover:bg-hover hover:text-fg"
            }`}
          >
            <Icon className={active ? "text-sage" : "text-fg-3"} /> {label}
          </Link>
        );
      })}
      <div className="mt-3 border-t border-line pt-3">
        <Link href="/app" className="flex h-8 items-center gap-2 rounded-control px-2.5 text-ui text-fg-2 hover:bg-hover hover:text-fg">
          <IconArrowUpRight className="text-fg-3" /> Back to climbOS
        </Link>
      </div>
    </nav>
  );
}

/** Under 768px the sidebar is hidden: the same pages as a row of tabs that scrolls sideways. */
export function AdminNavBar() {
  const isActive = useActive();
  return (
    <LinkTabs
      aria-label="Admin"
      className="md:hidden"
      items={[...ADMIN_NAV.map((n) => ({ href: n.href, label: n.label, active: isActive(n.href) })), { href: "/app", label: "Back to climbOS", active: false }]}
    />
  );
}
