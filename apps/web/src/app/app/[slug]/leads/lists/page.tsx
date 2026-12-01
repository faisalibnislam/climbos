import type { Metadata } from "next";
import { AssistantRows } from "@/components/assistant/rows";
import Link from "next/link";
import { ManualRunButtons } from "@/components/manual-run/manual-run-buttons";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { DataTable, EmptyState, PageBody, Pill, buttonClass, type Column } from "@/components/ui";
import { IconUsers } from "@/components/icons";
import { formatDate } from "@/lib/format";
import { KIND_LABEL, TIER_LABEL, isSignalKind } from "@/lib/intent";
import { intentRanges } from "@/lib/leads-filters";
import { must, mustRows } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../page-header";
import { ListRowMenu } from "./list-menu";
import { SmartUrlSearch } from "../smart-url-search";

export const metadata: Metadata = { title: "Lead lists" };

export default function LeadLists({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} header={false} label="Loading your lists" />}>
      <Content params={params} />
    </Suspense>
  );
}

const FILTER_TEXT: Record<string, (v: string) => string> = {
  q: (v) => `name or website has "${v}"`,
  category: (v) => `category "${v}"`,
  city: (v) => `in ${v}`,
  min_score: (v) => `score ${v} or more`,
  has_email: (v) => (v === "verified" ? "has a checked person" : "has a company email"),
  enriched: (v) => (v === "yes" ? "enriched" : "not enriched yet"),
  intent: (v) => (v === "any" ? "has buying signals" : `${(TIER_LABEL[v as keyof typeof TIER_LABEL] ?? v).toLowerCase()} intent`),
  signal: (v) => `signal: ${(isSignalKind(v) ? KIND_LABEL[v] : v).toLowerCase()}`,
};

/** "Category "dentist", in Leeds" for a saved filter. */
function describe(filters: Record<string, unknown>): string {
  const parts = Object.entries(filters)
    .filter(([k, v]) => FILTER_TEXT[k] && typeof v === "string" && v)
    .map(([k, v]) => FILTER_TEXT[k]!(v as string));
  const text = parts.length ? parts.join(", ") : "all companies";
  return text.charAt(0).toUpperCase() + text.slice(1);
}

type ListRow = { id: string; name: string; kind: string; filters: unknown; created_at: string; companies: number };

async function Content({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  // One round: the lists and every list's count (hand-picked and saved filters alike), counted in the database.
  const [listsRes, countsRes] = await Promise.all([
    supabase.from("lead_lists").select("id, name, kind, filters, created_at").eq("workspace_id", ws.id).order("created_at", { ascending: false }),
    supabase.rpc("lead_list_counts", { ws: ws.id, ranges: intentRanges() }),
  ]);
  const counts = new Map((must(countsRes, "list counts", []) as { list_id: string; companies: number }[]).map((c) => [c.list_id, Number(c.companies)]));
  const lists: ListRow[] = mustRows(listsRes, "lists").map((l) => ({ ...(l as Omit<ListRow, "companies">), companies: counts.get(l.id) ?? 0 }));
  const canEdit = ws.role !== "viewer";
  const base = `/app/${slug}/leads`;

  const columns: Column<ListRow>[] = [
    {
      key: "list",
      header: "List",
      cell: (l) => (
        <span className="flex min-w-0 flex-col">
          <Link href={`${base}/companies?list=${l.id}`} className="truncate font-medium hover:underline">
            {l.name}
          </Link>
          <span className="truncate text-meta font-normal text-fg-2">{l.kind === "static" ? "Picked by hand" : describe((l.filters ?? {}) as Record<string, unknown>)}</span>
        </span>
      ),
    },
    { key: "kind", header: "Kind", width: "w-36", cell: (l) => <Pill tone={l.kind === "static" ? "neutral" : "info"}>{l.kind === "static" ? "Picked" : "Updates itself"}</Pill> },
    { key: "companies", header: "Companies", align: "right", width: "w-28", cell: (l) => l.companies.toLocaleString("en-GB") },
    { key: "made", header: "Made", width: "w-32", priority: 2, cell: (l) => formatDate(l.created_at) },
  ];

  return (
    <PageBody>
      <AssistantRows type="list" visible={lists.map((l) => l.id)} />
      {/* Plain language to a new list: Enter opens Companies with the filters read, where Save as list keeps them. */}
      <SmartUrlSearch ws={ws.id} page="lists" target={`${base}/companies`} placeholder="Describe the companies for a new list, then press Enter" label="Describe the companies for a new list in plain language" />
      <DataTable
        caption="Lists"
        columns={columns}
        rows={lists}
        rowKey={(l) => l.id}
        count={lists.length ? `${lists.length} ${lists.length === 1 ? "list" : "lists"}` : undefined}
        actions={(l) => (
          <span className="flex items-center gap-1">
            {/* Enrich or check buying intent for every company on the list. */}
            {canEdit && l.companies ? <ManualRunButtons slug={slug} target={{ list_id: l.id }} what={l.name} count={l.companies} canPay={ws.role === "owner"} variant="ghost" /> : null}
            <ListRowMenu slug={slug} id={l.id} name={l.name} canEdit={canEdit} />
          </span>
        )}
        empty={
          <EmptyState
            icon={<IconUsers />}
            title="No lists yet"
            body="Group companies to work on together. Tick them on Companies and press Add to list, or save a set of filters."
            action={
              <Link href={`${base}/companies`} className={buttonClass("primary", "lg")}>
                Pick companies
              </Link>
            }
          />
        }
      />
    </PageBody>
  );
}
