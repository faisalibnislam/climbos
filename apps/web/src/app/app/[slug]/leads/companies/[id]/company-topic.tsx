import Link from "next/link";
import { Section } from "@/components/ui";
import { createClient } from "@/lib/supabase/server";
import { ExampleCustomerSwitch } from "../topic-controls";

// A company's topic group and its most similar companies (docs/mac-architecture-plan.md
// stage 2c item 12), on its Overview tab. Similar companies come from the
// engine's exact scan of the workspace's e5 vectors (climbos_similar_companies);
// "Find more like this" opens the full ranked list.

type Topic = { cluster_id: string | null; assigned: string; lookalike: number | null; lookalike_nearest: string | null };
type Hit = { id: string; score: number };
type Peer = { id: string; name: string; category: string | null; city: string | null };

export async function CompanyTopicSection({ slug, workspaceId, companyId, canEdit }: { slug: string; workspaceId: string; companyId: string; canEdit: boolean }) {
  const supabase = await createClient();
  const base = `/app/${slug}/leads/companies`;
  const [topicRes, vectorRes, settingsRes, wonRes, similarRes] = await Promise.all([
    supabase.from("company_topics").select("cluster_id, assigned, lookalike, lookalike_nearest").eq("company_id", companyId).maybeSingle(),
    supabase.from("company_embeddings").select("company_id").eq("company_id", companyId).maybeSingle(),
    supabase.from("lead_settings").select("lookalike_on, lookalike_seeds").eq("workspace_id", workspaceId).maybeSingle(),
    supabase.from("deals").select("id").eq("workspace_id", workspaceId).eq("company_id", companyId).eq("stage", "won").limit(1),
    supabase.rpc("climbos_similar_companies", { ws: workspaceId, seeds: [companyId], lim: 6 }),
  ]);
  const topic = (topicRes.data ?? null) as Topic | null;
  const hasText = !!vectorRes.data;
  const settings = (settingsRes.data ?? null) as { lookalike_on: boolean; lookalike_seeds: string[] } | null;
  const won = (wonRes.data ?? []).length > 0;
  const chosen = settings?.lookalike_seeds?.includes(companyId) ?? false;
  const hits = (similarRes.error ? [] : ((similarRes.data ?? []) as Hit[])).slice(0, 6);
  const ids = [...hits.map((h) => h.id), ...(topic?.lookalike_nearest ? [topic.lookalike_nearest] : [])];
  const [clusterRes, peersRes] = await Promise.all([
    topic?.cluster_id ? supabase.from("topic_clusters").select("id, label, size, terms").eq("id", topic.cluster_id).maybeSingle() : Promise.resolve({ data: null }),
    ids.length ? supabase.from("companies").select("id, name, category, city").in("id", ids) : Promise.resolve({ data: [] }),
  ]);
  const cluster = (clusterRes.data ?? null) as { id: string; label: string; size: number; terms: string[] } | null;
  const peers = new Map(((peersRes.data ?? []) as Peer[]).map((p) => [p.id, p]));

  const where = !hasText
    ? "Too little website text to place it yet: enrich it so climbOS can read what it does."
    : cluster
      ? null
      : topic
        ? "It fits no topic group closely."
        : "It's waiting to be grouped (within the hour).";

  return (
    <Section
      card
      title="Topic and similar companies"
      description="Grouped by what their websites say, by the local model on this Mac."
      actions={hasText ? <Link href={`${base}/similar?to=${companyId}`} className="text-meta text-fg-2 hover:text-fg hover:underline">Find more like this</Link> : null}
    >
      {cluster ? (
        <p className="text-meta">
          <span className="text-fg-2">Topic: </span>
          <Link href={`${base}?topic=${cluster.id}`} className="font-medium hover:underline">
            {cluster.label}
          </Link>
          <span className="text-fg-2">
            {" "}
            ({cluster.size.toLocaleString("en-GB")} companies{topic?.assigned === "nearest" ? ", joined since the last grouping" : ""})
          </span>
        </p>
      ) : (
        <p className="text-meta text-fg-2">{where}</p>
      )}
      {hits.length ? (
        <p className="text-meta text-fg-2">Most similar, by what their websites say (1 would be identical):</p>
      ) : null}
      {hits.length ? (
        <ul className="flex flex-col divide-y divide-line">
          {hits.map((h) => {
            const p = peers.get(h.id);
            if (!p) return null;
            const sub = [p.category, p.city].filter(Boolean).join(", ");
            return (
              <li key={h.id} className="flex min-w-0 items-center justify-between gap-3 py-1.5">
                <span className="flex min-w-0 flex-col">
                  <Link href={`${base}/${h.id}`} className="truncate text-meta font-medium hover:underline">
                    {p.name}
                  </Link>
                  {sub ? <span className="truncate text-meta text-fg-2">{sub}</span> : null}
                </span>
                <span className="tnum shrink-0 text-meta text-fg-2">{h.score.toFixed(2)}</span>
              </li>
            );
          })}
        </ul>
      ) : null}
      {settings?.lookalike_on && topic?.lookalike !== null && topic?.lookalike !== undefined && topic.lookalike_nearest ? (
        <p className="text-meta text-fg-2">
          Closest example customer:{" "}
          <Link href={`${base}/${topic.lookalike_nearest}`} className="hover:underline">
            {peers.get(topic.lookalike_nearest)?.name ?? "one of them"}
          </Link>{" "}
          (similarity {topic.lookalike.toFixed(2)}, counted in the fit score).
        </p>
      ) : null}
      {canEdit ? (
        won ? (
          <p className="text-meta text-fg-2">A won deal makes it an example customer for look-alikes.</p>
        ) : (
          <ExampleCustomerSwitch slug={slug} companyId={companyId} initial={chosen} />
        )
      ) : null}
    </Section>
  );
}
