import Link from "next/link";
import { EmptyState, Section } from "@/components/ui";
import { IconTarget } from "@/components/icons";
import { createClient } from "@/lib/supabase/server";
import { RegroupButton } from "./topic-controls";

// Leads › Companies › Group by topic (docs/mac-architecture-plan.md stage 2c
// item 12): the workspace's topic groups, biggest first, each with its name,
// size, the words that set it apart and a few typical companies. A group
// opens the list filtered to it (?topic=<id>).

export type TopicGroupRow = {
  id: string;
  label: string;
  label_source: "terms" | "qwen";
  terms: string[];
  size: number;
  examples: { id: string; name: string }[];
  intent_topic_id: string | null;
};

export type TopicState = { built_at: string | null; built_companies: number; grouped: number; clusters: number; note: string | null };

const n = (x: number) => x.toLocaleString("en-GB");

function ago(iso: string): string {
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (mins < 2) return "just now";
  if (mins < 60) return `${mins} minutes ago`;
  const h = Math.round(mins / 60);
  if (h < 36) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? "" : "s"} ago`;
}

/** One line on what the grouping covers and when it last ran. */
export function topicSummary(state: TopicState | null, groups: number, total: number): string {
  if (!state?.built_at) return state?.note ?? "Companies are grouped by what their websites say once the local model has read them.";
  const grouped = Math.min(total, state.grouped);
  return `${n(grouped)} of ${n(total)} companies in ${n(groups)} groups, grouped ${ago(state.built_at)}${state.note ? `. ${state.note}` : "."}`;
}

export async function TopicGroups({ slug, workspaceId, canEdit, base, total }: { slug: string; workspaceId: string; canEdit: boolean; base: string; total: number }) {
  const supabase = await createClient();
  const [groupsRes, stateRes, ungroupedRes] = await Promise.all([
    supabase.from("topic_clusters").select("id, label, label_source, terms, size, examples, intent_topic_id").eq("workspace_id", workspaceId).order("size", { ascending: false }).limit(300),
    supabase.from("topic_state").select("built_at, built_companies, grouped, clusters, note").eq("workspace_id", workspaceId).maybeSingle(),
    supabase.from("company_embeddings").select("company_id", { count: "exact", head: true }).eq("workspace_id", workspaceId),
  ]);
  const groups = ((groupsRes.data ?? []) as TopicGroupRow[]).filter((g) => g.size > 0);
  const topicIds = [...new Set(groups.map((g) => g.intent_topic_id).filter((x): x is string => !!x))];
  const topicNames = new Map(
    topicIds.length ? (((await supabase.from("intent_topics").select("id, name").in("id", topicIds)).data ?? []) as { id: string; name: string }[]).map((t) => [t.id, t.name]) : [],
  );
  const state = (stateRes.data ?? null) as TopicState | null;
  const withText = ungroupedRes.count ?? 0;
  const grouped = groups.reduce((s, g) => s + g.size, 0);

  return (
    <Section
      title="Companies by topic"
      description={topicSummary(state, groups.length, total)}
      actions={canEdit ? <RegroupButton slug={slug} label={state?.built_at ? "Regroup now" : "Group now"} /> : null}
    >
      {groups.length ? (
        <>
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {groups.map((g) => (
              <li key={g.id} className="flex min-w-0 flex-col gap-2 rounded-card border border-line bg-surface p-4">
                <div className="flex min-w-0 items-baseline justify-between gap-2">
                  <Link href={`${base}?topic=${g.id}`} className="truncate font-medium hover:underline">
                    {g.label}
                  </Link>
                  <span className="tnum shrink-0 text-meta text-fg-2">{n(g.size)}</span>
                </div>
                {g.terms.length ? <p className="truncate text-meta text-fg-2">{g.terms.slice(0, 6).join(" · ")}</p> : null}
                {g.intent_topic_id && topicNames.get(g.intent_topic_id) ? <p className="truncate text-meta text-fg-2">Industry: {topicNames.get(g.intent_topic_id)}</p> : null}
                <ul className="flex min-w-0 flex-col gap-0.5">
                  {g.examples.slice(0, 3).map((e) => (
                    <li key={e.id} className="truncate text-meta">
                      <Link href={`${base}/${e.id}`} className="hover:underline">
                        {e.name || "Unnamed company"}
                      </Link>
                    </li>
                  ))}
                </ul>
                <Link href={`${base}?topic=${g.id}`} className="mt-auto text-meta text-fg-2 hover:text-fg hover:underline">
                  See all {n(g.size)}
                </Link>
              </li>
            ))}
          </ul>
          {total > grouped ? (
            <p className="text-meta text-fg-2">
              <Link href={`${base}?topic=none`} className="hover:underline">
                {n(total - grouped)} companies aren&apos;t in a group
              </Link>
              {withText < total ? `: ${n(total - withText)} have too little website text yet (enrich them first), the rest fit no group closely.` : ": they fit no group closely."}
            </p>
          ) : null}
        </>
      ) : (
        <EmptyState
          icon={<IconTarget />}
          title={state?.built_at ? "No groups yet" : "Not grouped yet"}
          body={state?.note ?? "Groups appear once the local model has read the companies' websites. Enrich companies first, then group them."}
        />
      )}
    </Section>
  );
}
