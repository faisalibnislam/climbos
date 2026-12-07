"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ComponentType, SVGProps } from "react";
import { IconArrowUpRight, IconBoxArchive, IconBuilding, IconChart, IconDatabase, IconGlobe, IconHome, IconInbox, IconKey, IconLaptop, IconList, IconMicrochip, IconPlug, IconSend, IconServer, IconSettings, IconShieldCheck, IconSpark, IconUsers } from "@/components/icons";
import { LinkTabs } from "@/components/ui/link-tabs";
import { CLIMBOS_LOCAL } from "@/lib/supabase/env";

type NavItem = { href: string; label: string; icon: ComponentType<SVGProps<SVGSVGElement>> };
/** A labelled section of the sidebar; `label: null` is the ungrouped top (Overview). */
export type NavGroup = { label: string | null; items: NavItem[] };

const OVERVIEW: NavItem = { href: "/admin", label: "Overview", icon: IconHome };
// People and roles live in Settings › Team; this opens it.
const TEAM: NavItem = { href: "/admin/admins", label: "Team", icon: IconShieldCheck };
const WORKSPACES: NavItem = { href: "/admin/workspaces", label: "Workspaces", icon: IconBuilding };
const AUDIT: NavItem = { href: "/admin/audit", label: "Audit log", icon: IconList };
const DIRECTORY: NavItem = { href: "/admin/directory", label: "Directory", icon: IconDatabase };
const KEYS: NavItem = { href: "/admin/keys", label: "API keys", icon: IconKey };
const STATUS: NavItem = { href: "/admin/status", label: "Platform status", icon: IconChart };
const ENGINE: NavItem = { href: "/admin/outreach-engine", label: "Outreach engine", icon: IconServer };
const MANAGED: NavItem = { href: "/admin/outreach", label: "Managed sending", icon: IconSend };
const SETTINGS: NavItem = { href: "/admin/settings", label: "Settings", icon: IconSettings };
const DEMO_REQUESTS: NavItem = { href: "/admin/demo-requests", label: "Demo requests", icon: IconInbox };

/**
 * The Mac app's Admin (docs/ux-audit.md, decision 5): five sections. The web-era Users page is not here (its address
 * redirects to Team), and workspace plans and credits are hidden on the workspace pages. Demo requests came back in
 * G38: climbos.app's form posts to the relay and the requests are handled here.
 */
export const MAC_ADMIN_NAV: NavGroup[] = [
  { label: null, items: [OVERVIEW] },
  { label: "Team and access", items: [TEAM, DEMO_REQUESTS, WORKSPACES, AUDIT] },
  {
    label: "Data",
    items: [
      DIRECTORY,
      // Data management (docs/Plan.md 10.20).
      { href: "/admin/data", label: "Data", icon: IconBoxArchive },
      // Every source climbOS reads: status, use and cost this month, switches, keys and caps (intelligence step 5).
      { href: "/admin/sources", label: "Data sources", icon: IconPlug },
      // First-party website intent (docs/site-intent.md): the team's sites, their snippet and consent.
      { href: "/admin/websites", label: "Websites", icon: IconGlobe },
    ],
  },
  { label: "Sending", items: [ENGINE, MANAGED] },
  {
    label: "AI and Macs",
    items: [
      // The assistant's cloud model, backup model and keys (Owners and Admins; owner decisions 2026-12-03).
      { href: "/admin/assistant", label: "Assistant", icon: IconSpark },
      // The local AI models on this Mac and the team's Macs: versions, updates, rollback, per-feature models.
      { href: "/admin/models", label: "Local AI models", icon: IconMicrochip },
      { href: "/admin/devices", label: "Devices", icon: IconLaptop },
      KEYS,
    ],
  },
  { label: "System", items: [SETTINGS, STATUS] },
];

/** The web console (climbos.app, frozen to fixes): one list, as before. */
export const WEB_ADMIN_NAV: NavGroup[] = [
  {
    label: null,
    items: [
      OVERVIEW,
      DEMO_REQUESTS,
      { href: "/admin/users", label: "Users", icon: IconUsers },
      WORKSPACES,
      DIRECTORY,
      KEYS,
      STATUS,
      ENGINE,
      MANAGED,
      SETTINGS,
      AUDIT,
      TEAM,
    ],
  },
];

export const ADMIN_NAV_GROUPS: NavGroup[] = CLIMBOS_LOCAL ? MAC_ADMIN_NAV : WEB_ADMIN_NAV;

/** Every page of the console, in sidebar order. */
export const ADMIN_NAV: NavItem[] = ADMIN_NAV_GROUPS.flatMap((g) => g.items);

function useActive() {
  const path = usePathname();
  return (href: string) => (href === "/admin" ? path === "/admin" : path === href || path.startsWith(`${href}/`));
}

export function AdminNav({ groups = ADMIN_NAV_GROUPS }: { groups?: NavGroup[] }) {
  const isActive = useActive();
  return (
    <nav aria-label="Admin" className="flex flex-col gap-0.5">
      {groups.map((g, gi) => (
        <div key={g.label ?? `group-${gi}`} role={g.label ? "group" : undefined} aria-label={g.label ?? undefined} className={`flex flex-col gap-0.5 ${g.label ? "mt-3" : ""}`}>
          {g.label ? (
            <p aria-hidden="true" className="flex h-6 items-center px-2.5 text-caption text-fg-2">
              {g.label}
            </p>
          ) : null}
          {g.items.map(({ href, label, icon: Icon }) => {
            const active = isActive(href);
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={`flex h-8 shrink-0 items-center gap-2 rounded-control px-2.5 text-ui ${
                  active ? "bg-surface font-medium text-fg shadow-xs ring-1 ring-line" : "text-fg-2 hover:bg-hover hover:text-fg"
                }`}
              >
                <Icon className={active ? "text-sage" : "text-fg-3"} /> {label}
              </Link>
            );
          })}
        </div>
      ))}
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
