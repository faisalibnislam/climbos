import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { Banner, DataTable, EmptyState, PageBody, Pill, Section, Tooltip, buttonClass, type Column } from "@/components/ui";
import { SegmentedLinks } from "@/components/ui/segmented";
import { IconTarget } from "@/components/icons";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../../page-header";
import { scoreTone } from "../score-tone";
import { directoryLookalike, type LookalikeSeed } from "@/lib/directory-lookalike";

// Leads › Companies › Similar companies (docs/mac-architecture-plan.md stage 2c
// item 12): "Find more like this" from a company (?to=<id>, or several ids
// separated by commas) and look-alikes of the example customers
// (?from=customers: the companies chosen as examples and those with won deals).
// Ranked by an exact scan of the workspace's e5 vectors in the engine
// (climbos_similar_companies), best first. "Find similar in the Directory" turns
// the seeds' industry, size and country into Find filters (gap G16).

export const metadata: Metadata = { title: "Similar companies" };

type Params = Promise<{ slug: string }>;
type Search = Promise<Record<string, string | string[] | undefined>>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIMIT = 100;

export default function SimilarCompanies({ params, searchParams }: { params: Params; searchParams: Search }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} header={false} label="Finding similar companies" />}>
      <Content params={params} searchParams={searchParams} />
    </Suspense>
  );
}

type Row = { id: string; name: string; category: string | null; city: string | null; fit_score: number | null; score: number; seed: string };

async function Content({ params, searchParams }: { params: Params; searchParams: Search }) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const base = `/app/${slug}/leads/companies`;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const fromCustomers = one(sp.from) === "customers";
  const to = one(sp.to).split(",").map((s) => s.trim()).filter((s) => UUID.test(s)).slice(0, 50);

  let seeds = to;
  if (fromCustomers) {
    const r = await supabase.rpc("lookalike_seeds", { ws: ws.id });
    seeds = ((r.data ?? []) as string[]).slice(0, 200);
  }
  const views = [
    ...(to.length ? [{ href: `${base}/similar?to=${to.join(",")}`, label: to.length === 1 ? "Like this company" : `Like these ${to.length}`, active: !fromCustomers }] : []),
    { href: `${base}/similar?from=customers`, label: "Like your customers", active: fromCustomers },
  ];

  const seedRows = seeds.length ? (((await supabase.from("companies").select("id, name, domain, country, facts").eq("workspace_id", ws.id).in("id", seeds.slice(0, 200))).data ?? []) as ({ id: string; name: string } & LookalikeSeed)[]) : [];
  const inDirectory = directoryLookalike(seedRows);
  const directoryLink = inDirectory ? (
    <Tooltip content={`Searches the climbOS Directory by your ${fromCustomers ? "customers'" : seedRows.length === 1 ? "company's" : "companies'"} ${inDirectory.uses.join(", ")}, leaving ${seedRows.length === 1 ? "it" : "them"} out.`}>
      <Link href={`/app/${slug}/leads/directory?${inDirectory.query}`} className={buttonClass("secondary", "sm")}>
        Find similar in the Directory
      </Link>
    </Tooltip>
  ) : null;
  const seedName = new Map(seedRows.map((s) => [s.id, s.name]));
  const title = fromCustomers ? "Look-alikes of your customers" : seedRows.length === 1 ? `Companies like ${seedRows[0]!.name}` : `Companies like these ${seedRows.length}`;

  if (!seeds.length) {
    return (
      <PageBody>
        <SegmentedLinks aria-label="Similar to" items={views} size="sm" className="self-start" />
        <EmptyState
          icon={<IconTarget />}
          title={fromCustomers ? "No example customers yet" : "Pick a company"}
          body={fromCustomers ? "Mark companies as example customers on their page, or win deals: look-alikes are ranked against them." : "Open a company and choose Find more like this."}
          action={
            <Link href={base} className={buttonClass("secondary")}>
              Go to Companies
            </Link>
          }
        />
      </PageBody>
    );
  }

  const res = await supabase.rpc("climbos_similar_companies", { ws: ws.id, seeds, lim: LIMIT });
  const hits = (res.error ? [] : ((res.data ?? []) as { id: string; score: number; seed: string }[])) ?? [];
  const details = hits.length
    ? (((await supabase.from("companies").select("id, name, category, city, fit_score").eq("workspace_id", ws.id).is("removed_at", null).in("id", hits.map((h) => h.id))).data ?? []) as Omit<Row, "score" | "seed">[])
    : [];
  const byId = new Map(details.map((d) => [d.id, d]));
  const rows: Row[] = hits.flatMap((h) => {
    const d = byId.get(h.id);
    return d ? [{ ...d, score: h.score, seed: h.seed }] : [];
  });

  const columns: Column<Row>[] = [
    {
      key: "company",
      header: "Company",
      cell: (c) => {
        const sub = [c.category, c.city].filter(Boolean).join(", ");
        return (
          <span className="flex min-w-0 flex-col">
            <Link href={`${base}/${c.id}`} className="truncate font-medium hover:underline">
              {c.name}
            </Link>
            {sub ? <span className="truncate text-meta font-normal text-fg-2">{sub}</span> : null}
          </span>
        );
      },
    },
    { key: "similarity", header: "Similarity", align: "right", width: "w-28", cell: (c) => <span className="tnum">{c.score.toFixed(2)}</span> },
    ...(seeds.length > 1 ? [{ key: "like", header: "Most like", priority: 2 as const, cell: (c: Row) => <span className="truncate">{seedName.get(c.seed) ?? ""}</span> }] : []),
    {
      key: "score",
      header: "Score",
      width: "w-24",
      cell: (c) =>
        c.fit_score === null ? null : (
          <Pill tone={scoreTone(c.fit_score)}>
            <span className="tnum">{c.fit_score}</span>
          </Pill>
        ),
    },
  ];

  return (
    <PageBody>
      <SegmentedLinks aria-label="Similar to" items={views} size="sm" className="self-start" />
      <Section title={title} description="Ranked by how closely their websites describe the same work, by the local model on this Mac." actions={directoryLink}>
        {res.error ? (
          <Banner tone="info">Similar companies are worked out in the climbOS app on a Mac.</Banner>
        ) : (
          <DataTable
            caption={title}
            columns={columns}
            rows={rows}
            rowKey={(c) => c.id}
            count={rows.length ? `${rows.length} most similar` : undefined}
            empty={
              <EmptyState
                kind="no-results"
                icon={<IconTarget />}
                title="Nothing to compare yet"
                body={fromCustomers ? "Your example customers need website text first: enrich them, and the local model reads them within the hour." : "This company needs website text first: enrich it, and the local model reads it within the hour."}
              />
            }
          />
        )}
      </Section>
    </PageBody>
  );
}
