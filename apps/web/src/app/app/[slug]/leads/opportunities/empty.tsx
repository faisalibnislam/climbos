// The Opportunities list's empty states: nothing yet (what makes them
// appear, and a way to start), nothing matching the filters, and the end of
// the pages. Server-safe; the Refresh button is a client component.

import Link from "next/link";
import type { ReactNode } from "react";
import { EmptyState, buttonClass } from "@/components/ui";
import { IconTarget } from "@/components/icons";

export type EmptyKind = "none" | "filtered" | "past-end";

export function OpportunitiesEmpty({ kind, slug, clearHref, refresh }: { kind: EmptyKind; slug: string; clearHref: string; refresh?: ReactNode }) {
  if (kind === "past-end")
    return (
      <EmptyState
        kind="no-results"
        icon={<IconTarget />}
        title="That's every opportunity"
        body="There are none after this page."
        action={
          <Link href={clearHref} className={buttonClass("secondary")}>
            Back to the first page
          </Link>
        }
      />
    );
  if (kind === "filtered")
    return (
      <EmptyState
        kind="no-results"
        icon={<IconTarget />}
        title="No opportunities match these filters"
        body="Try fewer filters, or part of a company name."
        action={
          <Link href={clearHref} className={buttonClass("secondary")}>
            Clear filters
          </Link>
        }
      />
    );
  return (
    <EmptyState
      icon={<IconTarget />}
      title="No opportunities yet"
      body="They appear once your offers are set and buying signals arrive for companies on a deal or in a list."
      action={
        <div className="flex flex-col items-center gap-3">
          <Link href={`/app/${slug}/settings/business#offers`} className={buttonClass("secondary")}>
            Set your offers
          </Link>
          {refresh}
        </div>
      }
    />
  );
}
