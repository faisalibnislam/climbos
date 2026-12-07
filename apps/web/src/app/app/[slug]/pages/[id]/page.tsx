import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { buttonClass, ButtonLink, PageBody, Pill, Section, Stat, StatGrid } from "@/components/ui";
import { IconArrowRight, IconArrowUpRight, IconLayout } from "@/components/icons";
import { PageDataError, mustCount, mustRows } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { blockCount } from "@/lib/landing";
import { formatDateTime } from "@/lib/format";
import { myTimeZone } from "@/lib/me";
import { PageHeader, PageSkeleton } from "../../page-header";
import { pageState, thirtyDaysAgo, type PageRow } from "../status";
import { DeleteForm, PublishForm, SettingsForm, UnpublishForm } from "./forms";
import { PublishPanel, type PublishState } from "./publish-panel";

// The Mac app publishes to climbOS cloud (G34): the approved version is rendered on the Mac and uploaded through the
// team's relay, which serves it (publish-panel.tsx). The web app keeps its own /p/ pages.
const MAC_APP = process.env.NEXT_PUBLIC_CLIMBOS_DESKTOP === "1";

export const metadata: Metadata = { title: "Landing page" };

type Params = Promise<{ slug: string; id: string }>;

export default function LandingPageDetail({ params }: { params: Params }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={2} rows={3} />}>
      <DetailContent params={params} />
    </Suspense>
  );
}

type Approval = { id: string; status: string; created_at: string } | null;

async function DetailContent({ params }: { params: Params }) {
  const { slug, id } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws || !/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [supabase, tz] = await Promise.all([createClient(), myTimeZone()]);
  const since = thirtyDaysAgo();
  // One round: the page (with its approval), its views, the response count and the latest responses.
  const [pageRes, views, responses, recent, publishRes] = await Promise.all([
    supabase.from("landing_pages").select("*, approval:approvals!publish_approval_id(id, status, created_at)").eq("id", id).eq("workspace_id", ws.id).maybeSingle(),
    supabase.from("page_views").select("day, views").eq("page_id", id).gte("day", since).then((r) => mustRows(r, "page views")),
    supabase.from("page_submissions").select("id", { count: "exact", head: true }).eq("page_id", id).then((r) => mustCount(r, "form responses")),
    supabase
      .from("page_submissions")
      .select("id, fields, consent, created_at")
      .eq("page_id", id)
      .order("created_at", { ascending: false })
      .limit(5)
      .then((r) => mustRows(r, "form responses")),
    MAC_APP ? supabase.rpc("landing_page_publish_state", { page: id }) : Promise.resolve({ data: null, error: null }),
  ]);
  if (publishRes.error) throw new PageDataError("this page's publishing", publishRes.error);
  if (pageRes.error) throw new PageDataError("this page", pageRes.error);
  const p = pageRes.data;
  if (!p) notFound();
  const approval = p.approval as Approval;
  const st = pageState(p as PageRow, new Set(approval?.status === "pending" ? [approval.id] : []));
  const canEdit = ws.role !== "viewer";
  const totalViews = views.reduce((sum, v) => sum + v.views, 0);
  const path = `/p/${slug}/${p.slug}`;
  const blocks = blockCount(p.data);
  const when = (iso: string | null) => formatDateTime(iso, { timeZone: tz });
  const publish = MAC_APP && publishRes.data ? ({ ...(publishRes.data as Omit<PublishState, "status">), status: p.status } as PublishState) : null;
  const onWeb = Boolean(publish?.livePath);
  const pills = publish
    ? [
        onWeb ? { label: "Live", tone: "good" as const } : { label: "Draft", tone: "neutral" as const },
        ...(onWeb && publish.draftHash !== publish.liveHash ? [{ label: "Changes not published yet", tone: "warn" as const }] : []),
        ...(st.waiting ? [{ label: "Waiting for approval", tone: "info" as const }] : []),
      ]
    : st.pills;

  return (
    <>
      <PageHeader
        breadcrumb={[{ label: "Landing pages", href: `/app/${slug}/pages` }]}
        title={p.title}
        tags={pills.map((pill) => (
          <Pill key={pill.label} tone={pill.tone}>
            {pill.label}
          </Pill>
        ))}
        description={publish ? (onWeb && publish.liveUrl ? `Live at ${publish.liveUrl}` : "Not on the web yet") : st.live ? `Live at ${path}` : `Goes live at ${path} once you approve it`}
        actions={
          <>
            {st.live && !publish ? (
              <a href={path} target="_blank" rel="noreferrer" className={buttonClass("secondary")}>
                <IconArrowUpRight /> View live<span className="sr-only"> (opens in a new tab)</span>
              </a>
            ) : null}
            <ButtonLink href={`/app/${slug}/pages/${id}/edit`} variant={canEdit ? "primary" : "secondary"}>
              <IconLayout /> {canEdit ? "Edit page" : "Preview"}
            </ButtonLink>
          </>
        }
      />
      <PageBody width="dashboard">
        <div className="grid items-start gap-section lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="flex min-w-0 flex-col gap-section">
            {publish ? (
              <Section title="Publishing" card>
                <PublishPanel slug={slug} id={id} pageSlug={p.slug} canEdit={canEdit} blocks={blocks} waiting={st.waiting} state={publish} liveAtText={when(publish.liveAt)} />
                {st.waiting ? (
                  <Link href={`/app/${slug}/approvals`} className="inline-flex w-fit items-center gap-1 text-ui font-medium text-sage hover:underline">
                    Go to Approvals <IconArrowRight />
                  </Link>
                ) : null}
              </Section>
            ) : (
            <Section title="Publishing" card actions={st.live && canEdit ? <UnpublishForm slug={slug} id={id} /> : null}>
              <p className="max-w-prose text-body text-fg-2">
                {st.waiting
                    ? `Waiting in Approvals since ${when(approval?.created_at ?? null)}. Editing the page now cancels the request.`
                    : st.live && !st.changed
                      ? `Live since ${when(p.published_at)}. Edits stay in the draft until a new version is approved.`
                      : st.live
                        ? "You've changed the page since it went live. Visitors still see the approved version."
                        : blocks === 0
                          ? "The page is empty. Open the editor, add a few blocks, then ask to publish."
                          : "Not live yet. Asking to publish sends this exact version to Approvals."}
              </p>
              {canEdit && !st.waiting && (!st.live || st.changed) && blocks > 0 ? (
                <PublishForm slug={slug} id={id} label={st.live ? "Ask to publish changes" : "Ask to publish"} />
              ) : null}
              {st.waiting ? (
                <Link href={`/app/${slug}/approvals`} className="inline-flex w-fit items-center gap-1 text-ui font-medium text-sage hover:underline">
                  Go to Approvals <IconArrowRight />
                </Link>
              ) : null}
            </Section>
            )}

            <Section title="Settings" card>
              <SettingsForm
                slug={slug}
                id={id}
                readOnly={!canEdit}
                values={{ title: p.title, slug: p.slug, seo_title: p.seo_title, seo_description: p.seo_description, theme_color: p.theme_color }}
              />
            </Section>

            {canEdit ? (
              <Section title="Delete page" description="Removes the page, its views and its form responses. Contacts it created stay." actions={<DeleteForm slug={slug} id={id} />}>
                {null}
              </Section>
            ) : null}
          </div>

          <div className="flex min-w-0 flex-col gap-section">
            <StatGrid count={2}>
              <Stat label="Views, 30 days" value={totalViews.toLocaleString("en-GB")} />
              <Stat label="Responses" value={responses.toLocaleString("en-GB")} href={`/app/${slug}/pages/${id}/submissions`} />
            </StatGrid>
            <p className="-mt-4 text-meta text-fg-2">Views count once per visit. No cookies or IP addresses are kept.</p>
            <Section
              title="Latest responses"
              card
              flush
              actions={
                <Link href={`/app/${slug}/pages/${id}/submissions`} className="text-meta font-medium text-sage hover:underline">
                  See all
                </Link>
              }
            >
              {recent.length ? (
                <ul className="flex flex-col pb-1">
                  {recent.map((r) => {
                    const f = r.fields as Record<string, string>;
                    return (
                      <li key={r.id} className="flex flex-col gap-0.5 border-t border-line px-4 py-2.5 first:border-0">
                        <span className="flex items-center justify-between gap-2">
                          <span className="truncate text-ui font-medium text-fg">{f.name || f.email || f.phone}</span>
                          {r.consent ? <Pill tone="good">Opted in</Pill> : <Pill>No consent</Pill>}
                        </span>
                        <span className="truncate text-meta text-fg-2">{f.email}</span>
                        <span className="tnum text-meta text-fg-2">{when(r.created_at)}</span>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="px-4 pb-4 text-ui text-fg-2">No responses yet. They show here when someone sends the form.</p>
              )}
            </Section>
          </div>
        </div>
      </PageBody>
    </>
  );
}
