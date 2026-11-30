// "Hot this week" on Overview: the companies whose buying intent jumped in
// the last week, with why. A self-contained server component (it loads its
// own data), so it can sit in any slot inside a Suspense boundary.

import Link from "next/link";
import { OverviewCard } from "../../overview-cards";
import { formatReasons, likelyNeed, parseReasons } from "@/lib/intent";
import { createClient } from "@/lib/supabase/server";
import { IntentBadge } from "./intent-badge";

export type HotRow = { company_id: string; name: string; score: number; previous: number | null; reasons: unknown; need: unknown };

export async function HotThisWeek({ slug, workspaceId }: { slug: string; workspaceId: string }) {
  const supabase = await createClient();
  const { data } = await supabase.rpc("intent_hot_this_week", { ws: workspaceId, max_count: 5 });
  return <HotThisWeekCard slug={slug} rows={(data ?? []) as HotRow[]} />;
}

export function HotThisWeekCard({ slug, rows }: { slug: string; rows: HotRow[] }) {
  // Nothing hot yet: the card stays out of the way.
  if (!rows.length) return null;
  const now = new Date();
  return (
    <OverviewCard
      id="hot-this-week"
      title="Hot this week"
      description="Companies whose buying signals jumped, with the evidence."
      link={{ href: `/app/${slug}/leads/companies?intent=hot&sort=intent`, label: "All hot companies" }}
    >
      <ul className="overflow-hidden rounded-card border border-line bg-surface">
        {rows.map((r) => {
          const need = likelyNeed(r.need);
          const up = r.previous === null ? "New this week" : r.score > r.previous ? `Up ${r.score - r.previous} from ${r.previous}` : null;
          return (
            <li key={r.company_id} className="flex flex-col gap-0.5 border-b border-line px-4 py-3 last:border-0">
              <div className="flex flex-wrap items-center gap-2">
                <Link href={`/app/${slug}/leads/companies/${r.company_id}`} className="text-ui font-medium hover:underline">{r.name}</Link>
                <IntentBadge score={r.score} />
                {up ? <span className="tnum text-meta text-fg-2">{up}</span> : null}
              </div>
              <p className="text-meta text-fg-2">{formatReasons(parseReasons(r.reasons), now)}</p>
              {need ? <p className="text-meta">Likely need: {need.offering}</p> : null}
            </li>
          );
        })}
      </ul>
    </OverviewCard>
  );
}
