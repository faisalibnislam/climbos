"use client";

import Link from "next/link";
import { useParams, usePathname } from "next/navigation";

const tabs = [
  { href: "", label: "Find" },
  { href: "/companies", label: "Companies" },
  { href: "/contacts", label: "People" },
  { href: "/pipeline", label: "Pipeline" },
  { href: "/outreach", label: "Outreach" },
];

export function LeadsTabs(_: { params: Promise<{ slug: string }> }) {
  const { slug } = useParams<{ slug: string }>();
  const path = usePathname();
  const base = `/app/${slug}/leads`;
  return (
    <nav className="-mb-px flex gap-1">
      {tabs.map((t) => {
        const to = base + t.href;
        const active = t.href === "" ? path === base : path.startsWith(to);
        return (
          <Link
            key={t.label}
            href={to}
            className={`border-b-2 px-2.5 pb-2.5 pt-1 text-[13px] ${active ? "border-fg font-medium text-fg" : "border-transparent text-fg-2 hover:border-line-3 hover:text-fg"}`}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
