import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { Card, EmptyState, Pill } from "@/components/ui";
import { IconLayout } from "@/components/icons";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageHeader, PageSkeleton } from "../page-header";
import { CreatePageForm } from "./create-page-form";
import { pageState, thirtyDaysAgo, type PageRow } from "./status";
import { LivoformCard } from "../polish-cards";

export const metadata: Metadata = { title: "Landing pages" };

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ livoform?: string }> };

export default function LandingPages({ params, searchParams }: Props) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <PagesContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function PagesContent({ params, searchParams }: Props) {
  const { slug } = await params;
  const { livoform } = await searchParams;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const since = thirtyDaysAgo();
  const [{ data: pages }, { data: approvals }, { data: views }, { data: subs }] = await Promise.all([
    supabase
      .from("landing_pages")
      .select("id, slug, title, status, data, published_data, published_seo, seo_title, seo_description, theme_color, publish_approval_id, updated_at")
      .eq("workspace_id", ws.id)
      .order("updated_at", { ascending: false }),
    supabase.from("approvals").select("id").eq("workspace_id", ws.id).eq("kind", "page.publish").eq("status", "pending"),
    supabase.from("page_views").select("page_id, views").eq("workspace_id", ws.id).gte("day", since).limit(10000),
    supabase.from("page_submissions").select("page_id").eq("workspace_id", ws.id).gte("created_at", since).limit(10000),
  ]);
  const pending = new Set((approvals ?? []).map((a) => a.id));
  const viewCount = new Map<string, number>();
  for (const v of views ?? []) viewCount.set(v.page_id, (viewCount.get(v.page_id) ?? 0) + v.views);
  const subCount = new Map<string, number>();
  for (const r of subs ?? []) subCount.set(r.page_id, (subCount.get(r.page_id) ?? 0) + 1);
  const canEdit = ws.role !== "viewer";

  return (
    <>
      <PageHeader
        title="Landing pages"
        subtitle="Build a page with drag-and-drop blocks and a lead form. Each version goes live only after it's approved."
      />
      <div className="flex flex-col gap-4 p-6">
        {canEdit ? <CreatePageForm slug={slug} /> : null}
        {!pages?.length ? (
          <EmptyState
            icon={<IconLayout />}
            title="No pages yet"
            body="Start from a local business, online store offer or software waitlist page. Form responses land in your contacts with the consent people gave."
          />
        ) : (
          <Card className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-[13px]">
              <thead>
                <tr className="border-b border-line text-left text-xs text-fg-3">
                  <th className="px-4 py-2 font-medium">Page</th>
                  <th className="px-4 py-2 font-medium">Status</th>
                  <th className="px-4 py-2 text-right font-medium">Views (30 days)</th>
                  <th className="px-4 py-2 text-right font-medium">Responses (30 days)</th>
                </tr>
              </thead>
              <tbody>
                {pages.map((p) => {
                  const st = pageState(p as PageRow, pending);
                  return (
                    <tr key={p.id} className="border-b border-line last:border-0 hover:bg-hover">
                      <td className="px-4 py-2.5">
                        <span className="flex items-center gap-2">
                          <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full" style={{ background: p.theme_color }} />
                          <Link href={`/app/${slug}/pages/${p.id}`} className="font-medium hover:underline">{p.title}</Link>
                        </span>
                        <p className="pl-4.5 text-xs text-fg-3">/p/{slug}/{p.slug}</p>
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="flex flex-wrap gap-1">
                          {st.pills.map((pill) => (
                            <Pill key={pill.label} tone={pill.tone}>{pill.label}</Pill>
                          ))}
                        </div>
                      </td>
                      <td className="tnum px-4 py-2.5 text-right">{(viewCount.get(p.id) ?? 0).toLocaleString("en-GB")}</td>
                      <td className="tnum px-4 py-2.5 text-right">{(subCount.get(p.id) ?? 0).toLocaleString("en-GB")}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card>
        )}
        <LivoformCard slug={slug} workspaceId={ws.id} canEdit={canEdit} back="pages" notice={livoform} />
      </div>
    </>
  );
}
