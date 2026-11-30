"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { IconArrowUpRight, IconChart, IconHome, IconMail, IconSettings, IconUsers } from "@/components/icons";
import { IconBuilding, IconDatabase, IconInbox, IconKey, IconList, IconShield } from "./icons";

const items = [
  { href: "/admin", label: "Overview", icon: IconHome },
  { href: "/admin/demo-requests", label: "Demo requests", icon: IconInbox },
  { href: "/admin/users", label: "Users", icon: IconUsers },
  { href: "/admin/workspaces", label: "Workspaces", icon: IconBuilding },
  { href: "/admin/directory", label: "Directory", icon: IconDatabase },
  { href: "/admin/keys", label: "API keys", icon: IconKey },
  { href: "/admin/status", label: "Platform status", icon: IconChart },
  { href: "/admin/outreach-engine", label: "Outreach engine", icon: IconMail },
  { href: "/admin/outreach", label: "Managed sending", icon: IconMail },
  { href: "/admin/settings", label: "Settings", icon: IconSettings },
  { href: "/admin/audit", label: "Audit log", icon: IconList },
  { href: "/admin/admins", label: "Admins", icon: IconShield },
];

function useActive() {
  const path = usePathname();
  return (href: string) => (href === "/admin" ? path === "/admin" : path === href || path.startsWith(`${href}/`));
}

export function AdminNav() {
  const isActive = useActive();
  return (
    <nav className="flex flex-col gap-0.5">
      {items.map(({ href, label, icon: Icon }) => {
        const active = isActive(href);
        return (
          <Link
            key={href}
            href={href}
            className={`flex h-8 items-center gap-2 rounded-md px-2.5 text-[13px] ${
              active ? "bg-surface font-medium text-fg shadow-xs ring-1 ring-line" : "text-fg-2 hover:bg-hover hover:text-fg"
            }`}
          >
            <Icon className={active ? "text-sage" : ""} /> {label}
          </Link>
        );
      })}
      <Link href="/app" className="mt-3 flex h-8 items-center gap-2 rounded-md border-t border-line px-2.5 pt-px text-[13px] text-fg-2 hover:bg-hover hover:text-fg">
        <IconArrowUpRight /> Back to climbOS
      </Link>
    </nav>
  );
}

/** The same links as a scrolling row, for narrow screens where the sidebar is hidden. */
export function AdminNavBar() {
  const isActive = useActive();
  return (
    <nav className="flex gap-1 overflow-x-auto border-b border-line px-3 py-2 md:hidden">
      {items.map(({ href, label }) => (
        <Link
          key={href}
          href={href}
          className={`flex h-7 shrink-0 items-center rounded-md px-2.5 text-[13px] ${
            isActive(href) ? "bg-hover font-medium text-fg" : "text-fg-2 hover:bg-hover hover:text-fg"
          }`}
        >
          {label}
        </Link>
      ))}
      <Link href="/app" className="flex h-7 shrink-0 items-center gap-1 rounded-md px-2.5 text-[13px] text-fg-2 hover:bg-hover hover:text-fg">
        Back to climbOS <IconArrowUpRight />
      </Link>
    </nav>
  );
}
