import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { deleteContent, setContentStatus } from "@/app/content-actions";
import { Banner, Card, PageBody, Pill } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { myTimeZone } from "@/lib/me";
import { PageDataError } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { goesOut, STATUS_LABEL, STATUS_TONE, type ContentKind, type ContentStatus } from "@/lib/content";
import { MEDIA_BUCKET, fromRow, isStorageRef, storagePath } from "@/lib/content-media";
import type { BusinessType } from "@climbos/social";
import { PageHeader, PageSkeleton } from "../../page-header";
import { ContentEditor, type EditorValues } from "./editor";
import { PublishStatus } from "./publish-status";

export const metadata: Metadata = { title: "Content" };

type Params = Promise<{ slug: string; id: string }>;

export default function ContentPage({ params }: { params: Params }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ContentPageContent params={params} />
    </Suspense>
  );
}

const BUSINESS_TYPES = new Set(["ecommerce", "local_services", "agency", "saas", "b2b", "other"]);

async function ContentPageContent({ params }: { params: Params }) {
  const { slug, id } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws || !/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [supabase, tz] = await Promise.all([createClient(), myTimeZone()]);
  const res = await supabase.from("content_items").select("*").eq("id", id).eq("workspace_id", ws.id).maybeSingle();
  if (res.error) throw new PageDataError("this post", res.error);
  const item = res.data;
  if (!item) notFound();

  const media = fromRow((item.media_urls ?? []) as string[], (item.media_alt ?? []) as string[], item.media_meta);
  const stored = media.filter((m) => isStorageRef(m.ref));
  // Everything else the editor needs, at once: members come with their names, and
  // uploaded files (private) get links that last an hour.
  const [{ data: campaigns }, { data: audits }, { data: linkedPlanItem }, { data: people }, { data: profile }, { data: approval }, { data: signed }] = await Promise.all([
    supabase.from("campaigns").select("id, name").eq("workspace_id", ws.id).order("created_at", { ascending: false }).limit(200),
    // Plan items from the newest finished audit only (each audit writes a fresh plan, so older ones repeat).
    supabase
      .from("site_audits")
      .select("id, plan_items(id, title, status, rank)")
      .eq("workspace_id", ws.id)
      .eq("status", "done")
      .order("started_at", { ascending: false })
      .order("rank", { referencedTable: "plan_items" })
      .limit(1),
    item.plan_item_id ? supabase.from("plan_items").select("id, title").eq("id", item.plan_item_id).maybeSingle() : Promise.resolve({ data: null }),
    supabase.rpc("workspace_member_profiles", { ws: ws.id }),
    supabase.from("business_profiles").select("business_model").eq("workspace_id", ws.id).maybeSingle(),
    item.approval_id
      ? supabase.from("approvals").select("status, decision_note, decided_at").eq("id", item.approval_id).maybeSingle()
      : Promise.resolve({ data: null }),
    stored.length ? supabase.storage.from(MEDIA_BUCKET).createSignedUrls(stored.map((m) => storagePath(m.ref)), 3600) : Promise.resolve({ data: [] }),
  ]);

  const status = item.status as ContentStatus;
  const kind = item.kind as ContentKind;
  const channels = (item.channels ?? []) as string[];
  const outgoing = goesOut(kind, channels);
  const canEdit = ws.role !== "viewer";
  const locked = outgoing && status === "published";
  const model = profile?.business_model as string | null;

  const latestPlan = ((audits?.[0]?.plan_items ?? []) as { id: string; title: string; status: string }[]).filter((p) => p.status !== "dismissed");
  const planItems = linkedPlanItem && !latestPlan.some((p) => p.id === linkedPlanItem.id) ? [linkedPlanItem, ...latestPlan] : latestPlan;
  const mediaPreviews: Record<string, string> = {};
  for (const s of (signed ?? []) as { path: string | null; signedUrl: string | null }[]) if (s.path && s.signedUrl) mediaPreviews[`storage:${s.path}`] = s.signedUrl;

  const values: EditorValues = {
    id: item.id,
    title: item.title,
    body: item.body ?? "",
    kind,
    channels,
    channelText: (item.channel_text ?? {}) as Record<string, string>,
    scheduledAt: item.scheduled_at,
    status,
    media,
    ownerId: item.owner_id,
    campaignId: item.campaign_id,
    planItemId: item.plan_item_id,
  };

  const approvalNote =
    approval?.status === "pending"
      ? { tone: "info" as const, text: "Waiting for approval. Changing the text, channels, media, descriptions or time cancels the request." }
      : approval?.status === "expired" && status !== "scheduled"
        ? { tone: "warn" as const, text: approval.decision_note ?? "The last request expired. Ask again." }
        : approval?.status === "rejected"
          ? { tone: "bad" as const, text: `Rejected${approval.decision_note ? `: ${approval.decision_note}` : "."} Change it and ask again.` }
          : approval?.status === "approved" && status === "scheduled"
            ? { tone: "good" as const, text: "Approved and scheduled. It goes out at that time to the connected accounts." }
            : null;

  return (
    <>
      <PageHeader
        breadcrumb={[{ label: "Content calendar", href: `/app/${slug}/calendar` }]}
        title={item.title}
        tags={<Pill tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Pill>}
        description={outgoing ? "A social post. It goes out only after you approve its text, channels and time." : "A planning record. Move it through the stages yourself."}
      />
      <PageBody>
        {approvalNote ? <Banner tone={approvalNote.tone}>{approvalNote.text}</Banner> : null}
        {outgoing ? (
          <PublishStatus slug={slug} itemId={item.id} workspaceId={ws.id} channels={channels} publishState={(item.publish_state as string | null) ?? null} />
        ) : null}
        <ContentEditor
          slug={slug}
          workspaceId={ws.id}
          timeZone={tz ?? "UTC"}
          mediaPreviews={mediaPreviews}
          values={values}
          readOnly={!canEdit || locked}
          businessType={(model && BUSINESS_TYPES.has(model) ? model : "other") as BusinessType}
          campaigns={(campaigns ?? []).map((c) => ({ id: c.id, label: c.name }))}
          planItems={planItems.map((p) => ({ id: p.id, label: p.title }))}
          people={((people ?? []) as { id: string; email: string; full_name: string | null }[]).map((p) => ({ id: p.id, label: p.full_name || p.email }))}
        />
        {canEdit && !locked ? (
          <Card className="flex flex-wrap items-center gap-2 p-4">
            {outgoing && status === "scheduled" ? (
              <form action={setContentStatus}>
                <input type="hidden" name="slug" value={slug} />
                <input type="hidden" name="id" value={item.id} />
                <input type="hidden" name="to" value="draft" />
                <SubmitButton variant="secondary" size="sm">Unschedule</SubmitButton>
              </form>
            ) : null}
            {status !== "cancelled" ? (
              <form action={setContentStatus}>
                <input type="hidden" name="slug" value={slug} />
                <input type="hidden" name="id" value={item.id} />
                <input type="hidden" name="to" value="cancelled" />
                <SubmitButton variant="ghost" size="sm">Cancel it</SubmitButton>
              </form>
            ) : (
              <form action={setContentStatus}>
                <input type="hidden" name="slug" value={slug} />
                <input type="hidden" name="id" value={item.id} />
                <input type="hidden" name="to" value="draft" />
                <SubmitButton variant="ghost" size="sm">Restore as draft</SubmitButton>
              </form>
            )}
            <form action={deleteContent} className="ml-auto">
              <input type="hidden" name="slug" value={slug} />
              <input type="hidden" name="id" value={item.id} />
              <SubmitButton variant="danger" size="sm">Delete</SubmitButton>
            </form>
          </Card>
        ) : null}
      </PageBody>
    </>
  );
}
