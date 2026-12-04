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
import { CONTACTED_LABEL, intentRanges, isContacted } from "@/lib/leads-filters";
import { must, mustRows } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../page-header";
import { ListRowMenu } from "./list-menu";
import { ListName } from "./list-name";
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
  contacted: (v) => `last contacted ${isContacted(v) ? CONTACTED_LABEL[v].toLowerCase() : v}`,
};

/** "Category "dentist", in Leeds" for a saved filter. */
function describe(filters: Record<string, unknown>): string {
  const parts = Object.entries(filters)
    .filter(([k, v]) => FILTER_TEXT[k] && typeof v === "string" && v)
    .map(([k, v]) => FILTER_TEXT[k]!(v as string));
  const text = parts.length ? parts.join(", ") : "all companies";
  return text.charAt(0).toUpperCase() + text.slice(1);
}

type ListRow = { id: string; name: string; kind: string; entity: "companies" | "people"; filters: unknown; created_at: string; size: number };

const n = (x: number) => x.toLocaleString("en-GB");

async function Content({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  // One round: the lists and every list's count (companies, hand-picked and saved filters alike, and people), counted in the database.
  const [listsRes, countsRes, peopleRes] = await Promise.all([
    supabase.from("lead_lists").select("id, name, kind, entity, filters, created_at").eq("workspace_id", ws.id).order("created_at", { ascending: false }),
    supabase.rpc("lead_list_counts", { ws: ws.id, ranges: intentRanges() }),
    supabase.rpc("lead_list_people_counts", { ws: ws.id }),
  ]);
  const counts = new Map((must(countsRes, "list counts", []) as { list_id: string; companies: number }[]).map((c) => [c.list_id, Number(c.companies)]));
  const peopleCounts = new Map((must(peopleRes, "list counts", []) as { list_id: string; people: number }[]).map((c) => [c.list_id, Number(c.people)]));
  const lists: ListRow[] = mustRows(listsRes, "lists").map((l) => {
    const row = l as Omit<ListRow, "size">;
    return { ...row, entity: row.entity === "people" ? "people" : "companies", size: (row.entity === "people" ? peopleCounts.get(row.id) : counts.get(row.id)) ?? 0 };
  });
  const canEdit = ws.role !== "viewer";
  const base = `/app/${slug}/leads`;

  const columns: Column<ListRow>[] = [
    {
      key: "list",
      header: "List",
      cell: (l) => (
        <span className="flex min-w-0 flex-col">
          <ListName slug={slug} id={l.id} name={l.name} href={l.entity === "people" ? `${base}/contacts?list=${l.id}` : `${base}/companies?list=${l.id}`} canEdit={canEdit} />
          <span className="truncate text-meta font-normal text-fg-2">
            {l.entity === "people" ? "People, picked by hand" : l.kind === "static" ? "Companies, picked by hand" : describe((l.filters ?? {}) as Record<string, unknown>)}
          </span>
        </span>
      ),
    },
    { key: "kind", header: "Kind", width: "w-36", cell: (l) => <Pill tone={l.kind === "static" ? "neutral" : "info"}>{l.kind === "static" ? "Picked" : "Updates itself"}</Pill> },
    { key: "size", header: "Size", align: "right", width: "w-32", cell: (l) => `${n(l.size)} ${l.entity === "people" ? (l.size === 1 ? "person" : "people") : l.size === 1 ? "company" : "companies"}` },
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
            {canEdit && l.size && l.entity === "companies" ? <ManualRunButtons slug={slug} target={{ list_id: l.id }} what={l.name} count={l.size} canPay={ws.role === "owner"} variant="ghost" /> : null}
            <ListRowMenu slug={slug} id={l.id} name={l.name} canEdit={canEdit} people={l.entity === "people"} />
          </span>
        )}
        empty={
          <EmptyState
            icon={<IconUsers />}
            title="No lists yet"
            body="Group companies or people to work on together. Tick them on Companies or People and press Add to list."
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
