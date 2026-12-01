import Link from "next/link";
import { Section } from "@/components/ui";
import { createClient } from "@/lib/supabase/server";
import { LookalikeSwitch } from "./topic-controls";

// Leads › Scoring › Similar to your customers (docs/mac-architecture-plan.md
// stage 2c item 12): the optional look-alike bonus on the fit score, and which
// companies count as example customers.

export async function LookalikeSection({ slug, workspaceId, canEdit }: { slug: string; workspaceId: string; canEdit: boolean }) {
  const supabase = await createClient();
  const [settingsRes, seedsRes, stateRes] = await Promise.all([
    supabase.from("lead_settings").select("lookalike_on, lookalike_seeds").eq("workspace_id", workspaceId).maybeSingle(),
    supabase.rpc("lookalike_seeds", { ws: workspaceId }),
    supabase.from("topic_state").select("lookalike_at, built_at").eq("workspace_id", workspaceId).maybeSingle(),
  ]);
  const s = (settingsRes.data ?? null) as { lookalike_on: boolean; lookalike_seeds: string[] } | null;
  const seeds = ((seedsRes.data ?? []) as string[]).length;
  const chosen = s?.lookalike_seeds?.length ?? 0;
  const state = (stateRes.data ?? null) as { lookalike_at: string | null; built_at: string | null } | null;
  const status = !s?.lookalike_on
    ? "Off: the fit score doesn't use look-alikes."
    : seeds < 2
      ? "On, but it needs at least two example customers: mark companies on their page, or win deals."
      : state?.lookalike_at
        ? `On: compared with ${seeds} example customers.`
        : `On: scores follow within the hour (${seeds} example customers).`;
  return (
    <Section
      title="Similar to your customers"
      description="An optional bonus for companies whose websites read like your best customers'."
    >
      <div className="flex flex-col gap-3">
        {canEdit ? <LookalikeSwitch slug={slug} initial={!!s?.lookalike_on} /> : null}
        <p className="text-meta text-fg-2">{status}</p>
        <p className="text-meta text-fg-2">
          Example customers: {chosen} chosen{seeds > chosen ? `, ${seeds - chosen} from won deals` : ""}.{" "}
          <Link href={`/app/${slug}/leads/companies/similar?from=customers`} className="hover:underline">
            See the look-alikes
          </Link>
        </p>
        <p className="text-meta text-fg-2">
          Up to 10 points: full points from similarity 0.21, none at 0.15 or less, measured on 201 real companies (two in three of a customer&apos;s own
          industry get points, one in seventeen of the rest). Each company&apos;s score says which customer it resembles; companies with too little website
          text are marked as missing that data.
        </p>
      </div>
    </Section>
  );
}
