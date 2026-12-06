// A company's deals (the Deals tab): every deal on the pipeline for this company, newest first,
// each opening its deal page. Create deal is in the page header.

import Link from "next/link";
import { DataTable, EmptyState, Pill, type Column } from "@/components/ui";
import { IconDeal } from "@/components/icons";
import { formatDate } from "@/lib/format";
import { mustRows } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { money, stageName } from "../../pipeline/stages";
import { loadStages } from "../../pipeline/stages-data";
import type { TabProps } from "./company-shared";

type Deal = { id: string; title: string; stage: string; value_cents: number; currency: string; updated_at: string };

const TONE: Record<string, "good" | "bad" | "info" | "neutral"> = { won: "good", lost: "bad", booked: "info" };

export async function DealsTab({ workspaceId, c, base }: TabProps) {
  const supabase = await createClient();
  const deals = mustRows(
    await supabase.from("deals").select("id, title, stage, value_cents, currency, updated_at").eq("workspace_id", workspaceId).eq("company_id", c.id).order("updated_at", { ascending: false }).limit(200),
    "the company's deals",
  ) as Deal[];
  const stages = await loadStages(supabase, workspaceId);
  const columns: Column<Deal>[] = [
    {
      key: "title",
      header: "Deal",
      cell: (d) => (
        <Link href={`${base}/pipeline/${d.id}`} className="truncate font-medium hover:underline">
          {d.title}
        </Link>
      ),
    },
    { key: "stage", header: "Stage", width: "w-40", cell: (d) => <Pill tone={TONE[d.stage] ?? "neutral"}>{stageName(stages, d.stage)}</Pill> },
    { key: "value", header: "Value", align: "right", width: "w-32", cell: (d) => (Number(d.value_cents) ? <span className="tnum">{money(Number(d.value_cents), d.currency)}</span> : null) },
    { key: "updated", header: "Updated", width: "w-32", priority: 2, cell: (d) => <span className="tnum text-fg-2">{formatDate(d.updated_at)}</span> },
  ];
  return (
    <DataTable
      caption={`Deals with ${c.name}`}
      columns={columns}
      rows={deals}
      rowKey={(d) => d.id}
      count={deals.length ? `${deals.length.toLocaleString("en-GB")} ${deals.length === 1 ? "deal" : "deals"}` : undefined}
      empty={<EmptyState icon={<IconDeal />} title="No deals yet" body="Create deal, at the top of this page, puts this company on your pipeline." />}
    />
  );
}
