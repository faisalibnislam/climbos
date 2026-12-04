import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { DataTable, EmptyState, PageBody, type Column } from "@/components/ui";
import { IconBoxArchive } from "@/components/icons";
import { must } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { TRASH_DAYS, trashKindLabel, type TrashKind } from "@/lib/trash";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageHeader, PageSkeleton } from "../page-header";
import { EmptyTrashButton, TrashRowActions } from "./trash-actions";

export const metadata: Metadata = { title: "Trash" };

export type TrashRow = {
  id: string;
  kind: TrashKind;
  label: string;
  item_count: number;
  detail: { people_kept?: number; people_erased?: number } | null;
  deleted_by_name: string | null;
  deleted_at: string;
  purge_at: string;
  can_restore: boolean;
};

export default function TrashPage({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} title="Trash" label="Loading the Trash" />}>
      <TrashContent params={params} />
    </Suspense>
  );
}

const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

async function TrashContent({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const rows = (must(await supabase.rpc("trash_list", { ws: ws.id }), "the Trash", []) as TrashRow[]).map((r) => ({ ...r, item_count: Number(r.item_count) }));
  // Owner and Admin restore anything and delete forever; a Member restores what they deleted.
  const canPurge = ws.role === "owner";
  const columns: Column<TrashRow>[] = [
    {
      key: "what",
      header: "What",
      cell: (t) => (
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-medium">{t.label}</span>
          <span className="truncate text-meta text-fg-2">
            {trashKindLabel(t.kind)}
            {t.detail?.people_kept ? ` · kept ${t.detail.people_kept === 1 ? "1 person" : `${t.detail.people_kept} people`}` : ""}
          </span>
        </span>
      ),
    },
    { key: "by", header: "Deleted by", priority: 2, cell: (t) => <span className="truncate text-fg-2">{t.deleted_by_name ?? "Someone on the team"}</span> },
    { key: "at", header: "Deleted", width: "w-36", cell: (t) => <span className="tnum whitespace-nowrap text-fg-2">{when(t.deleted_at)}</span> },
    { key: "purge", header: "Goes for good", width: "w-32", priority: 3, cell: (t) => <span className="tnum whitespace-nowrap text-fg-2">{day(t.purge_at)}</span> },
  ];
  return (
    <>
      <PageHeader
        title="Trash"
        description={`Deleted things stay here for ${TRASH_DAYS} days, then go for good.`}
        actions={canPurge && rows.length ? <EmptyTrashButton slug={slug} count={rows.length} /> : null}
      />
      <PageBody>
        <DataTable
          caption="Trash"
          columns={columns}
          rows={rows}
          rowKey={(t) => t.id}
          count={rows.length ? `${rows.length.toLocaleString("en-GB")} ${rows.length === 1 ? "item" : "items"}` : undefined}
          actions={(t) => <TrashRowActions slug={slug} id={t.id} label={t.label} canRestore={t.can_restore} canPurge={canPurge} />}
          empty={<EmptyState icon={<IconBoxArchive />} title="The Trash is empty" body={`When you delete something, it waits here for ${TRASH_DAYS} days so you can put it back.`} />}
        />
      </PageBody>
    </>
  );
}
