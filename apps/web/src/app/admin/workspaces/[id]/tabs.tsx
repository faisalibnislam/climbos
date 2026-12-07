"use client";

import { usePathname } from "next/navigation";
import { LinkTabs } from "@/components/ui/link-tabs";

const TABS = [
  { href: "", label: "Overview" },
  // The Mac app has no REST API: the page holds Connect Claude (the local MCP server) and webhooks there (G37).
  { href: "/api", label: process.env.NEXT_PUBLIC_CLIMBOS_DESKTOP === "1" ? "Connect Claude and webhooks" : "API keys and webhooks" },
  { href: "/ai", label: "AI" },
  { href: "/email", label: "Sending domain" },
  { href: "/integrations", label: "Integrations" },
];

/** The workspace's sections, flush under its header. */
export function WorkspaceTabs({ id }: { id: string }) {
  const path = usePathname();
  const base = `/admin/workspaces/${id}`;
  return (
    <LinkTabs
      aria-label="Workspace sections"
      items={TABS.map((t) => {
        const href = base + t.href;
        return { href, label: t.label, active: t.href === "" ? path === base : path === href || path.startsWith(`${href}/`) };
      })}
    />
  );
}
