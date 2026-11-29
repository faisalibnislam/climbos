import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { buttonClass, ButtonLink, Card, Eyebrow, Pill } from "@/components/ui";
import { IconArrowRight, IconArrowUpRight, IconInbox, IconLayout } from "@/components/icons";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { blockCount } from "@/lib/landing";
import { formatDateTime } from "@/lib/format";
import { PageHeader, PageSkeleton } from "../../page-header";
import { pageState, thirtyDaysAgo, type PageRow } from "../status";
import { DeleteForm, PublishForm, SettingsForm, UnpublishForm } from "./forms";

export const metadata: Metadata = { title: "Landing page" };

type Params = Promise<{ slug: string; id: string }>;

export default function LandingPageDetail({ params }: { params: Params }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <DetailContent params={params} />
    </Suspense>
  );
}

const when = (iso: string | null) => formatDateTime(iso);

async function DetailContent({ params }: { params: Params }) {
  const { slug, id } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws || !/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const supabase = await createClient();
  const { data: p } = await supabase.from("landing_pages").select("*").eq("id", id).eq("workspace_id", ws.id).maybeSingle();
  if (!p) notFound();
  const since = thirtyDaysAgo();
  const [{ data: approval }, { data: views }, { count: responses }, { data: recent }] = await Promise.all([
    p.publish_approval_id
      ? supabase.from("approvals").select("id, status, created_at").eq("id", p.publish_approval_id).maybeSingle()
      : Promise.resolve({ data: null }),
    supabase.from("page_views").select("day, views").eq("page_id", id).gte("day", since),
    supabase.from("page_submissions").select("id", { count: "exact", head: true }).eq("page_id", id),
    supabase.from("page_submissions").select("id, fields, consent, created_at").eq("page_id", id).order("created_at", { ascending: false }).limit(5),
  ]);
  const st = pageState(p as PageRow, new Set(approval?.status === "pending" ? [approval.id] : []));
  const canEdit = ws.role !== "viewer";
  const totalViews = (views ?? []).reduce((n, v) => n + v.views, 0);
  const path = `/p/${slug}/${p.slug}`;
  const blocks = blockCount(p.data);

  return (
    <>
      <div className="px-6 pt-4">
        <Link href={`/app/${slug}/pages`} className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-fg-3 hover:bg-hover hover:text-fg">
          <IconArrowRight className="rotate-180" width={12} height={12} /> Landing pages
        </Link>
      </div>
      <PageHeader
        title={p.title}
        subtitle={st.live ? `Live at ${path}` : `Will be live at ${path} once published`}
        actions={
          <div className="flex flex-wrap gap-2">
            {st.live ? (
              <a href={path} target="_blank" rel="noreferrer" className={buttonClass("secondary")}>
                <IconArrowUpRight /> View live<span className="sr-only"> (opens in a new tab)</span>
              </a>
            ) : null}
            <ButtonLink href={`/app/${slug}/pages/${id}/edit`} variant={canEdit ? "primary" : "secondary"}>
              <IconLayout /> {canEdit ? "Edit and preview" : "Preview"}
            </ButtonLink>
          </div>
        }
      />
      <div className="grid gap-4 p-6 lg:grid-cols-[2fr_1fr]">
        <div className="flex flex-col gap-4">
          <Card className="flex flex-col gap-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-col gap-1">
                <Eyebrow>Publishing</Eyebrow>
                <div className="flex flex-wrap gap-1">
                  {st.pills.map((pill) => (
                    <Pill key={pill.label} tone={pill.tone}>{pill.label}</Pill>
                  ))}
                </div>
              </div>
              {st.live && canEdit ? <UnpublishForm slug={slug} id={id} /> : null}
            </div>
            <p className="text-[13px] text-fg-2">
              {st.waiting
                ? `Waiting in Approvals since ${when(approval?.created_at ?? null)}. Editing the page now cancels the request.`
                : st.live && !st.changed
                  ? `Live since ${when(p.published_at)}. Edits stay in the draft until a new version is approved.`
                  : st.live
                    ? "You've changed the page since it went live. Visitors still see the approved version."
                    : blocks === 0
                      ? "The page is empty. Open the editor, add a few blocks, then press Publish."
                      : "Not live yet. Asking to publish sends this exact version to Approvals."}
            </p>
            {canEdit && !st.waiting && (!st.live || st.changed) && blocks > 0 ? (
              <PublishForm slug={slug} id={id} label={st.live ? "Ask to publish changes" : "Ask to publish"} />
            ) : null}
            {st.waiting ? (
              <Link href={`/app/${slug}/approvals`} className="inline-flex w-fit items-center gap-1 text-[13px] font-medium text-sage hover:underline">
                Go to Approvals <IconArrowRight />
              </Link>
            ) : null}
          </Card>

          <Card className="flex flex-col gap-3 p-4">
            <Eyebrow>Settings</Eyebrow>
            <SettingsForm
              slug={slug}
              id={id}
              readOnly={!canEdit}
              values={{ title: p.title, slug: p.slug, seo_title: p.seo_title, seo_description: p.seo_description, theme_color: p.theme_color }}
            />
          </Card>

          {canEdit ? (
            <Card className="flex flex-wrap items-center justify-between gap-2 p-4">
              <div>
                <p className="text-[13px] font-medium">Delete page</p>
                <p className="text-xs text-fg-3">Removes the page, its views and its form responses. Contacts it created stay.</p>
              </div>
              <DeleteForm slug={slug} id={id} />
            </Card>
          ) : null}
        </div>

        <div className="flex flex-col gap-4">
          <Card className="grid grid-cols-2 gap-3 p-4">
            <div>
              <Eyebrow>Views, 30 days</Eyebrow>
              <p className="figure text-2xl">{totalViews.toLocaleString("en-GB")}</p>
            </div>
            <div>
              <Eyebrow>Responses</Eyebrow>
              <p className="figure text-2xl">{(responses ?? 0).toLocaleString("en-GB")}</p>
            </div>
            <p className="col-span-2 text-xs text-fg-3">
              Views are counted once per visit. No cookies and no IP addresses are kept.
            </p>
          </Card>
          <Card className="flex flex-col">
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
              <Eyebrow>Latest responses</Eyebrow>
              <Link href={`/app/${slug}/pages/${id}/submissions`} className="text-xs font-medium text-sage hover:underline">See all</Link>
            </div>
            {recent?.length ? (
              <ul className="divide-y divide-line">
                {recent.map((r) => {
                  const f = r.fields as Record<string, string>;
                  return (
                    <li key={r.id} className="flex flex-col gap-0.5 px-4 py-2.5 text-[13px]">
                      <span className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium">{f.name || f.email || f.phone}</span>
                        {r.consent ? <Pill tone="good">Opted in</Pill> : <Pill>No consent</Pill>}
                      </span>
                      <span className="truncate text-xs text-fg-3">{f.email} · {when(r.created_at)}</span>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <div className="flex flex-col items-center gap-2 px-4 py-8 text-center text-[13px] text-fg-3">
                <IconInbox />
                No responses yet.
              </div>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
