import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { DataTable, EmptyState, PageBody, Pill, Section, type Column } from "@/components/ui";
import { IconLayout } from "@/components/icons";
import { mustRows } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageHeader, PageSkeleton } from "../page-header";
import { CreatePageForm } from "./create-page-form";
import { pageState, thirtyDaysAgo, type PageSummary } from "./status";
import { LivoformCard } from "../polish-cards";
import { DomainCard } from "./domain-card";

// The Mac app publishes to climbOS cloud (G34): "Live" means on the web, and the pages' address can be the team's own domain.
const MAC_APP = process.env.NEXT_PUBLIC_CLIMBOS_DESKTOP === "1";

export const metadata: Metadata = { title: "Landing pages" };

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ livoform?: string }> };

type Row = PageSummary & { slug: string; title: string; theme_color: string; views: number; responses: number; on_web?: boolean };

export default function LandingPages({ params, searchParams }: Props) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} title="Landing pages" label="Loading your landing pages" />}>
      <PagesContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

const n = (v: number) => v.toLocaleString("en-GB");

async function PagesContent({ params, searchParams }: Props) {
  const { slug } = await params;
  const { livoform } = await searchParams;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const since = thirtyDaysAgo();
  const [pageRows, approvals, domainRows] = await Promise.all([
    // Views, responses and whether a live page has unpublished changes, without downloading the documents.
    supabase.rpc("landing_pages_overview", { ws: ws.id, since }).then((r) => mustRows(r, "your landing pages")),
    supabase
      .from("approvals")
      .select("id")
      .eq("workspace_id", ws.id)
      .eq("kind", "page.publish")
      .eq("status", "pending")
      .then((r) => mustRows(r, "approvals")),
    MAC_APP ? supabase.from("workspace_page_domains").select("host, verified_at, error").eq("workspace_id", ws.id).then((r) => mustRows(r, "your pages' domain")) : Promise.resolve([]),
  ]);
  const domain = (domainRows[0] as { host: string; verified_at: string | null; error: string | null } | undefined) ?? null;
  const pending = new Set(approvals.map((a) => a.id));
  const pages = pageRows as Row[];
  const canEdit = ws.role !== "viewer";

  const columns: Column<Row>[] = [
    {
      key: "page",
      header: "Page",
      cell: (p) => (
        <span className="flex min-w-0 flex-col">
          <Link href={`/app/${slug}/pages/${p.id}`} className="truncate font-medium text-fg hover:underline">
            {p.title}
          </Link>
          <span className="truncate font-mono text-meta font-normal text-fg-2">{MAC_APP ? `/${p.slug}` : `/p/${slug}/${p.slug}`}</span>
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      cell: (p) => (
        <span className="flex flex-wrap gap-1">
          {(MAC_APP ? webPills(p, pending) : pageState(p, pending).pills).map((pill) => (
            <Pill key={pill.label} tone={pill.tone}>
              {pill.label}
            </Pill>
          ))}
        </span>
      ),
    },
    { key: "views", header: "Views, 30 days", align: "right", priority: 2, width: "w-36", cell: (p) => n(p.views) },
    { key: "responses", header: "Responses, 30 days", align: "right", priority: 2, width: "w-40", cell: (p) => n(p.responses) },
  ];

  return (
    <>
      <PageHeader title="Landing pages" description="Pages with a lead form. Each version goes live only after you approve it." />
      <PageBody width="dashboard">
        {!pages.length ? (
          canEdit ? (
            <Section title="Start your first page" description="Pick a starting point. You can change every block in the editor." card>
              <CreatePageForm slug={slug} first />
            </Section>
          ) : (
            <div className="rounded-card border border-line">
              <EmptyState icon={<IconLayout />} title="No pages yet" body="When someone on the team makes a page, it shows here with its views and responses." />
            </div>
          )
        ) : (
          <>
            <DataTable caption="Landing pages" count={`${pages.length} ${pages.length === 1 ? "page" : "pages"}`} columns={columns} rows={pages} rowKey={(p) => p.id} />
            {canEdit ? (
              <Section title="New page" card>
                <CreatePageForm slug={slug} />
              </Section>
            ) : null}
          </>
        )}
        {MAC_APP && pages.length ? (
          <Section title="Web address" card>
            <DomainCard slug={slug} workspaceId={ws.id} canManage={ws.role === "owner"} domain={domain} />
          </Section>
        ) : null}
        <LivoformCard slug={slug} workspaceId={ws.id} canEdit={canEdit} back="pages" notice={livoform} />
      </PageBody>
    </>
  );
}

/** The Mac app's pills: Live only when the page is on the web. */
function webPills(p: Row, pending: Set<string>) {
  const st = pageState(p, pending);
  return [
    p.on_web ? { label: "Live", tone: "good" as const } : { label: "Draft", tone: "neutral" as const },
    ...(p.on_web && st.changed ? [{ label: "Changes not published yet", tone: "warn" as const }] : []),
    ...(st.waiting ? [{ label: "Waiting for approval", tone: "info" as const }] : []),
  ];
}
