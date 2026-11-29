import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { cacheLife, cacheTag } from "next/cache";
import { Render } from "@puckeditor/core";
import { pageConfig } from "@/components/landing/puck-config";
import { PageFooter } from "@/components/landing/blocks";
import { createPublicClient } from "@/lib/supabase/public";
import { isPageData, PAGE_SLUG, WORKSPACE_SLUG, type PageData } from "@/lib/landing";
import { landingTag } from "@/lib/landing-cache";
import { ViewPing } from "./view-ping";

// A published landing page. Public: proxy.ts only guards /app, /onboarding,
// /invite and /admin. Shows only the approved snapshot (published_data).

type Params = Promise<{ workspace: string; page: string }>;
type Seo = { title?: string | null; seo_title?: string | null; seo_description?: string | null; theme_color?: string | null };
type Published = { page_id: string; workspace_name: string; data: PageData; seo: Seo | null };
type Footer = { sender_name: string | null; postal_address: string | null };

// Cached for hours per workspace (see lib/landing-cache.ts), so visitors don't
// wait on the database. Only anonymous data goes in: the arguments are the two
// slugs from the address, and the client has no cookies. A failed read is kept
// for seconds only, so a blip doesn't show "not found" for hours.
async function loadPage(workspace: string, page: string): Promise<Published | null> {
  "use cache";
  cacheTag(landingTag(workspace));
  if (!WORKSPACE_SLUG.test(workspace) || !PAGE_SLUG.test(page)) {
    cacheLife("hours");
    return null;
  }
  const { data, error } = await createPublicClient().rpc("get_published_page", { ws_slug: workspace, page_slug: page });
  if (error) cacheLife("seconds");
  else cacheLife("hours");
  const row = Array.isArray(data) ? (data[0] as Published | undefined) : undefined;
  return row && isPageData(row.data) ? row : null;
}

/** Sender name and postal address from the business profile, or nothing. */
async function loadFooter(workspace: string, page: string): Promise<Footer | null> {
  "use cache";
  cacheTag(landingTag(workspace));
  if (!WORKSPACE_SLUG.test(workspace) || !PAGE_SLUG.test(page)) {
    cacheLife("hours");
    return null;
  }
  const { data, error } = await createPublicClient().rpc("get_published_page_footer", { ws_slug: workspace, page_slug: page });
  if (error) cacheLife("seconds");
  else cacheLife("hours");
  if (error) return null;
  return Array.isArray(data) ? ((data[0] as Footer | undefined) ?? null) : null;
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { workspace, page } = await params;
  const p = await loadPage(workspace, page);
  if (!p) return { title: { absolute: "Page not found" }, robots: { index: false } };
  const title = p.seo?.seo_title || p.seo?.title || p.workspace_name;
  const description = p.seo?.seo_description || undefined;
  return {
    title: { absolute: title },
    description,
    openGraph: { title, description, type: "website", siteName: p.workspace_name },
    twitter: { card: "summary", title, description },
    other: p.seo?.theme_color ? { "theme-color": p.seo.theme_color } : undefined,
  };
}

export default function LandingPage({ params }: { params: Params }) {
  return (
    <Suspense fallback={<div className="min-h-dvh bg-white" />}>
      <PageContent params={params} />
    </Suspense>
  );
}

async function PageContent({ params }: { params: Params }) {
  const { workspace, page } = await params;
  const [p, footer] = await Promise.all([loadPage(workspace, page), loadFooter(workspace, page)]);
  if (!p) notFound();
  return (
    <div className="flex min-h-dvh flex-col bg-white">
      <main className="flex-1">
        <Render
          config={pageConfig}
          data={p.data}
          metadata={{ theme: p.seo?.theme_color ?? undefined, business: footer?.sender_name || p.workspace_name, address: footer?.postal_address ?? undefined, ws: workspace, page }}
        />
      </main>
      <PageFooter business={p.workspace_name} senderName={footer?.sender_name} postalAddress={footer?.postal_address} />
      <ViewPing ws={workspace} page={page} />
    </div>
  );
}
