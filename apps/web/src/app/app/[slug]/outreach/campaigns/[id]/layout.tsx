import { Suspense } from "react";
import { notFound } from "next/navigation";
import { Pill } from "@/components/ui";
import { PageHeader } from "@/components/ui/page";
import { PageSkeleton } from "../../../page-header";
import { LegacyBatch } from "../_legacy/legacy-batch";
import { createClient } from "@/lib/supabase/server";
import { editable, isRunning, loadCampaign } from "../campaign-data";
import { campaignStatus } from "../status";
import { CampaignActions, CampaignChanges, CampaignTabs } from "./campaign-header";

type Props = { params: Promise<{ slug: string; id: string }>; children: React.ReactNode };

export default function CampaignLayout(props: Props) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Content {...props} />
    </Suspense>
  );
}

async function Content({ params, children }: Props) {
  const { slug, id } = await params;
  const loaded = await loadCampaign(slug, id);
  if (!loaded) notFound();
  const { ws, campaign: c } = loaded;
  // Batches made before the outreach engine keep the page they were made with.
  if (c.engine === "legacy") return <LegacyBatch slug={slug} id={id} />;
  const s = campaignStatus(c.status, c.paused_at);
  const canEdit = editable(c.status, ws.role);
  const running = isRunning(c.status);
  // A running campaign's changes and new people wait for an Owner or Admin (gap G7).
  let waiting = 0;
  if (running) {
    const supabase = await createClient();
    const { count, error } = await supabase.from("outreach_items").select("id", { count: "exact", head: true }).eq("batch_id", c.id).eq("pending_approval", true);
    if (error) throw new Error("Couldn't load this campaign. Try again.");
    waiting = count ?? 0;
  }
  const changed = [
    c.revision?.steps ? "the emails" : null,
    c.revision?.settings ? "the settings" : null,
    c.revision?.name ? "the name" : null,
    waiting ? `${waiting} new ${waiting === 1 ? "person" : "people"}` : null,
  ].filter((x): x is string => !!x);

  const notes = [
    c.last_error && running ? (
      <p key="error" role="status" className="rounded-card bg-amber-soft px-3 py-2 text-ui text-amber">
        {c.last_error}
      </p>
    ) : null,
    running && changed.length ? (
      <CampaignChanges key="changes" slug={slug} id={c.id} changed={changed} asked={Boolean(c.revision_approval_id)} canEdit={canEdit} />
    ) : running && canEdit ? (
      <p key="running" className="text-meta text-fg-2">Running. Edits and new people wait for an Owner or Admin to approve them; the approved version keeps sending.</p>
    ) : null,
    !canEdit && ws.role !== "viewer" && c.status !== "draft" && c.status !== "pending" && !running ? (
      <p key="locked" className="text-meta text-fg-2">This campaign has ended. Start a new one to email more people.</p>
    ) : null,
    c.status === "pending" ? (
      <p key="pending" className="text-meta text-fg-2">
        Waiting for an Owner or Admin in Approvals. Changing anything here cancels the request.
      </p>
    ) : null,
  ].filter(Boolean);

  // The campaign is the page: its name is the title, under "Outreach / Campaigns" (December audit #38).
  return (
    <div className="flex min-w-0 flex-col">
      <PageHeader
        title={c.name}
        breadcrumb={[
          { label: "Outreach", href: `/app/${slug}/outreach/campaigns` },
          { label: "Campaigns", href: `/app/${slug}/outreach/campaigns` },
        ]}
        tags={<Pill tone={s.tone}>{s.label}</Pill>}
        actions={ws.role !== "viewer" ? <CampaignActions slug={slug} id={c.id} status={c.status} paused={Boolean(c.paused_at)} hasSteps={c.steps.length > 0} /> : undefined}
        tabs={
          <>
            {notes.length ? <div className="flex flex-col gap-2 px-gutter pb-3">{notes}</div> : null}
            <CampaignTabs slug={slug} id={c.id} />
          </>
        }
      />
      {children}
    </div>
  );
}
