import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { Banner, PageBody, Section } from "@/components/ui";
import { mustRows } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { loadMarks } from "@/lib/lead-marks-data";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../page-header";
import { ImportForm } from "./import-form";
import { ColumnGuide } from "./column-guide";
import { formatDateTime } from "@/lib/format";

export const metadata: Metadata = { title: "Import leads" };
// One import_leads call adds the whole file (5,000 rows at most), and with the
// worker on, big files run there instead. The Mac app has no size cap: big files
// run on the engine in parts of 5,000 rows (gap G15).
export const maxDuration = 60;

export default function ImportLeads({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} rows={3} />}>
      <Content params={params} />
    </Suspense>
  );
}

const when = (iso: string) => formatDateTime(iso);

async function Content({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const pastRes = await supabase
    .from("lead_imports")
    .select("id, kind, filename, rows_total, rows_added, rows_skipped, rows_with_consent, rows_consent_dropped, attested, created_at")
    .eq("workspace_id", ws.id)
    .order("created_at", { ascending: false })
    .limit(10);
  const past = mustRows(pastRes, "earlier imports");
  // Who can own what the import adds: me and each teammate (lead-marks-data).
  const marks = ws.role === "viewer" ? null : await loadMarks(supabase, ws.id);

  return (
    <PageBody width="form">
      <Section title="Import a CSV" description={`Companies or people, ${process.env.NEXT_PUBLIC_CLIMBOS_DESKTOP === "1" ? "any size" : "up to about 5,000 rows"}. Rows already in your leads are skipped.`}>
        {ws.role === "viewer" ? <Banner>Only people on the team can import.</Banner> : <ImportForm slug={slug} me={marks?.me ?? null} members={marks?.members ?? []} />}
      </Section>
      <ColumnGuide />
      {past.length ? (
        <Section title="Earlier imports">
          <ul className="flex flex-col overflow-hidden rounded-card border border-line">
            {past.map((p) => (
              <li key={p.id} className="flex flex-col gap-0.5 border-b border-line px-4 py-2.5 last:border-0">
                <span className="flex flex-wrap items-baseline justify-between gap-2 text-ui">
                  <span className="min-w-0 truncate font-medium">{p.filename ?? "CSV file"}</span>
                  <span className="shrink-0 text-meta text-fg-2">{when(p.created_at)}</span>
                </span>
                <span className="text-meta text-fg-2">
                  {p.kind === "people" ? "People" : "Companies"}: {p.rows_added.toLocaleString("en-GB")} added, {p.rows_skipped.toLocaleString("en-GB")} skipped
                  {p.kind === "people" ? `, ${p.rows_with_consent} with stated consent` : ""}
                  {p.kind === "people" && p.rows_consent_dropped ? `, ${p.rows_consent_dropped} without consent (permission not confirmed)` : ""}
                  {p.kind === "people" && p.attested ? ". Permission confirmed" : ""}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </PageBody>
  );
}
