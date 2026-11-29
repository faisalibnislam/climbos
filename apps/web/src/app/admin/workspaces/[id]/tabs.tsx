"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  { href: "", label: "Overview" },
  { href: "/api", label: "API keys & webhooks" },
  { href: "/ai", label: "AI" },
  { href: "/email", label: "Sending domain" },
  { href: "/integrations", label: "Integrations" },
];

export function WorkspaceTabs({ id }: { id: string }) {
  const path = usePathname();
  const base = `/admin/workspaces/${id}`;
  return (
    <nav aria-label="Workspace sections" className="flex gap-1 overflow-x-auto border-b border-line px-4 py-2 sm:px-6">
      {TABS.map((t) => {
        const href = base + t.href;
        const active = t.href === "" ? path === base : path === href || path.startsWith(`${href}/`);
        return (
          <Link
            key={t.label}
            href={href}
            aria-current={active ? "page" : undefined}
            className={`flex h-7 shrink-0 items-center rounded-md px-2.5 text-[13px] ${active ? "bg-hover font-medium text-fg" : "text-fg-2 hover:bg-hover hover:text-fg"}`}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
