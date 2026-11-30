import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { Pill } from "@/components/ui";
import { PageSkeleton } from "../../../page-header";
import { LegacyBatch } from "../_legacy/legacy-batch";
import { editable, loadCampaign } from "../campaign-data";
import { campaignStatus } from "../status";
import { CampaignActions, CampaignTabs } from "./campaign-header";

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
  const running = c.status === "approved" || c.status === "sending";

  return (
    <div className="flex min-w-0 flex-col">
      <div className="flex flex-col gap-3 border-b border-line px-4 pt-4 sm:px-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1">
            <Link href={`/app/${slug}/outreach/campaigns`} className="w-fit text-xs text-fg-2 hover:text-fg">
              Campaigns
            </Link>
            <h2 className="flex min-w-0 flex-wrap items-center gap-2 text-[16px] font-semibold tracking-tight">
              <span className="min-w-0 [overflow-wrap:anywhere]">{c.name}</span>
              <Pill tone={s.tone}>{s.label}</Pill>
            </h2>
          </div>
          {ws.role !== "viewer" ? (
            <CampaignActions slug={slug} id={c.id} status={c.status} paused={Boolean(c.paused_at)} hasSteps={c.steps.length > 0} />
          ) : null}
        </div>
        {c.last_error && running ? (
          <p role="status" className="rounded-card bg-amber-soft px-3 py-2 text-[13px] text-amber">
            {c.last_error}
          </p>
        ) : null}
        {!canEdit && ws.role !== "viewer" && c.status !== "draft" && c.status !== "pending" ? (
          <p className="text-xs text-fg-2">
            {running ? "This campaign was approved, so its emails, people and settings stay as you approved them. You can pause or cancel it." : "This campaign has ended. Start a new one to email more people."}
          </p>
        ) : null}
        {c.status === "pending" ? <p className="text-xs text-fg-2">Waiting for the workspace owner in Approvals. Changing anything here cancels the request.</p> : null}
        <CampaignTabs slug={slug} id={c.id} />
      </div>
      {children}
    </div>
  );
}
