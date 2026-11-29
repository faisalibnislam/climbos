import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../page-header";
import { ImportForm } from "./import-form";

export const metadata: Metadata = { title: "Import leads" };
// Large files are imported row by row.
export const maxDuration = 300;

export default function ImportLeads({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Content params={params} />
    </Suspense>
  );
}

const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

async function Content({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const { data: past } = await supabase
    .from("lead_imports")
    .select("id, kind, filename, rows_total, rows_added, rows_skipped, rows_with_consent, created_at")
    .eq("workspace_id", ws.id)
    .order("created_at", { ascending: false })
    .limit(10);

  return (
    <div className="flex max-w-3xl flex-col gap-6 p-6">
      <div>
        <Link href={`/app/${slug}/leads/companies`} className="text-xs text-fg-3 hover:text-fg">Companies /</Link>
        <h2 className="text-lg">Import a CSV</h2>
        <p className="text-[13px] text-fg-2">Companies or people, up to about 5,000 rows. Duplicates (same domain or email) are skipped.</p>
      </div>
      {ws.role === "viewer" ? <p className="text-[13px] text-fg-3">Viewers can&apos;t import. Ask an owner or editor.</p> : <ImportForm slug={slug} />}
      {past?.length ? (
        <div className="flex flex-col gap-2">
          <p className="text-xs font-medium text-fg-2">Earlier imports</p>
          <ul className="flex flex-col gap-1 text-xs text-fg-3">
            {past.map((p) => (
              <li key={p.id}>
                {when(p.created_at)} · {p.filename ?? "CSV"} · {p.kind}: {p.rows_added} added, {p.rows_skipped} skipped
                {p.kind === "people" ? `, ${p.rows_with_consent} with stated consent` : ""}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
