import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { deleteContent, setContentStatus } from "@/app/content-actions";
import { Button, Card, Pill } from "@/components/ui";
import { IconArrowRight } from "@/components/icons";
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
  const supabase = await createClient();
  const { data: item } = await supabase.from("content_items").select("*").eq("id", id).eq("workspace_id", ws.id).maybeSingle();
  if (!item) notFound();

  const [{ data: campaigns }, { data: planItems }, { data: members }, { data: profile }, { data: approval }] = await Promise.all([
    supabase.from("campaigns").select("id, name").eq("workspace_id", ws.id).order("created_at", { ascending: false }).limit(200),
    supabase.from("plan_items").select("id, title").eq("workspace_id", ws.id).neq("status", "dismissed").order("rank").limit(200),
    supabase.from("workspace_members").select("user_id").eq("workspace_id", ws.id),
    supabase.from("business_profiles").select("business_model").eq("workspace_id", ws.id).maybeSingle(),
    item.approval_id
      ? supabase.from("approvals").select("status, decision_note, decided_at").eq("id", item.approval_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  const ids = (members ?? []).map((m) => m.user_id as string);
  const { data: people } = ids.length ? await supabase.from("profiles").select("id, email, full_name").in("id", ids) : { data: [] };

  const status = item.status as ContentStatus;
  const kind = item.kind as ContentKind;
  const channels = (item.channels ?? []) as string[];
  const outgoing = goesOut(kind, channels);
  const canEdit = ws.role !== "viewer";
  const locked = outgoing && status === "published";
  const model = profile?.business_model as string | null;

  const media = fromRow((item.media_urls ?? []) as string[], (item.media_alt ?? []) as string[], item.media_meta);
  // Uploaded files are private: the editor shows them through links that last an hour.
  const mediaPreviews: Record<string, string> = {};
  const stored = media.filter((m) => isStorageRef(m.ref));
  if (stored.length) {
    const { data: signed } = await supabase.storage.from(MEDIA_BUCKET).createSignedUrls(stored.map((m) => storagePath(m.ref)), 3600);
    for (const s of signed ?? []) if (s.path && s.signedUrl) mediaPreviews[`storage:${s.path}`] = s.signedUrl;
  }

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
        title={item.title}
        subtitle={outgoing ? "Social post. It's scheduled only after an owner or editor approves this exact text, channels and time." : "Planning record. Move it through the stages yourself."}
        actions={
          <div className="flex items-center gap-2">
            <Pill tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Pill>
            <Link href={`/app/${slug}/calendar`} className="flex items-center gap-1 text-[13px] text-fg-2 hover:text-fg">
              Calendar <IconArrowRight />
            </Link>
          </div>
        }
      />
      <div className="flex flex-col gap-4 p-6">
        {approvalNote ? (
          <p className={`rounded-md px-3 py-2 text-[13px] ${{ info: "bg-blue-soft text-blue", warn: "bg-amber-soft text-amber", bad: "bg-red-soft text-red", good: "bg-lime-soft text-sage" }[approvalNote.tone]}`}>
            {approvalNote.text}
          </p>
        ) : null}
        {outgoing ? (
          <PublishStatus slug={slug} itemId={item.id} workspaceId={ws.id} channels={channels} publishState={(item.publish_state as string | null) ?? null} />
        ) : null}
        <ContentEditor
          slug={slug}
          workspaceId={ws.id}
          mediaPreviews={mediaPreviews}
          values={values}
          readOnly={!canEdit || locked}
          businessType={(model && BUSINESS_TYPES.has(model) ? model : "other") as BusinessType}
          campaigns={(campaigns ?? []).map((c) => ({ id: c.id, label: c.name }))}
          planItems={(planItems ?? []).map((p) => ({ id: p.id, label: p.title }))}
          people={(people ?? []).map((p) => ({ id: p.id, label: p.full_name || p.email }))}
        />
        {canEdit && !locked ? (
          <Card className="flex flex-wrap items-center gap-2 p-4">
            {outgoing && status === "scheduled" ? (
              <form action={setContentStatus}>
                <input type="hidden" name="slug" value={slug} />
                <input type="hidden" name="id" value={item.id} />
                <input type="hidden" name="to" value="draft" />
                <Button type="submit" variant="secondary" size="sm">Unschedule</Button>
              </form>
            ) : null}
            {status !== "cancelled" ? (
              <form action={setContentStatus}>
                <input type="hidden" name="slug" value={slug} />
                <input type="hidden" name="id" value={item.id} />
                <input type="hidden" name="to" value="cancelled" />
                <Button type="submit" variant="ghost" size="sm">Cancel it</Button>
              </form>
            ) : (
              <form action={setContentStatus}>
                <input type="hidden" name="slug" value={slug} />
                <input type="hidden" name="id" value={item.id} />
                <input type="hidden" name="to" value="draft" />
                <Button type="submit" variant="ghost" size="sm">Restore as draft</Button>
              </form>
            )}
            <form action={deleteContent} className="ml-auto">
              <input type="hidden" name="slug" value={slug} />
              <input type="hidden" name="id" value={item.id} />
              <Button type="submit" variant="danger" size="sm">Delete</Button>
            </form>
          </Card>
        ) : null}
      </div>
    </>
  );
}
