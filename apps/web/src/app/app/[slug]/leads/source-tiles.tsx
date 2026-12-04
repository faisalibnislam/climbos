"use client";

import Link from "next/link";
import { IconCheck, IconCoins, IconInbox, IconSearch, IconUsers } from "@/components/icons";

export type LeadSource = "directory" | "map" | "funding";

/**
 * The ways to find leads, as choice tiles. The climbOS Directory comes first and
 * is where Find opens when it's on (owner decision 2026-12-04). The two searches
 * on Find are kept in the address (?find=map, ?find=funding) so a notification
 * can link to either; then a CSV import.
 */
export function SourceTiles({ slug, current, directory, b2b }: { slug: string; current: LeadSource | null; directory: boolean; b2b: boolean }) {
  const base = `/app/${slug}/leads`;
  // Without the Directory, Find itself is the map search, so its plain address is enough.
  const mapHref = directory ? `${base}?find=map` : base;
  const tiles = [
    ...(directory ? [{ href: `${base}/directory`, on: current === "directory", icon: <IconUsers />, title: "Directory", body: "Business people from public sources." }] : []),
    { href: mapHref, on: current === "map", icon: <IconSearch />, title: "Map listings", body: b2b ? "Businesses on public maps, by industry and city." : "Businesses on public maps, by kind and place." },
    { href: `${base}?find=funding`, on: current === "funding", icon: <IconCoins />, title: "Raised money", body: "US companies that just filed a Form D." },
    { href: `${base}/import`, on: false, icon: <IconInbox />, title: "Import a CSV", body: "A spreadsheet of companies or people." },
  ];
  return (
    <nav aria-label="Ways to find leads" className={`grid gap-3 sm:grid-cols-2 ${tiles.length === 4 ? "lg:grid-cols-4" : "lg:grid-cols-3"}`}>
      {tiles.map((t) => (
        <Link
          key={t.title}
          href={t.href}
          replace={t.href.startsWith(`${base}?`) || t.href === base}
          scroll={false}
          aria-current={t.on ? "page" : undefined}
          className={`relative flex min-w-0 flex-col gap-1 rounded-card border p-3 active:scale-[0.97] transition-[scale,border-color] duration-(--dur-press) ${t.on ? "border-leaf bg-lime-soft" : "border-line bg-surface [@media(hover:hover)]:hover:border-line-3 [@media(hover:hover)]:hover:shadow-sm"}`}
        >
          <span className="flex items-center gap-2 text-ui font-medium">
            <span className="text-fg-2 [&_svg]:size-4">{t.icon}</span>
            {t.title}
            {t.on ? <IconCheck className="ml-auto size-4 text-sage" /> : null}
          </span>
          <span className="text-meta text-fg-2">{t.body}</span>
        </Link>
      ))}
    </nav>
  );
}
