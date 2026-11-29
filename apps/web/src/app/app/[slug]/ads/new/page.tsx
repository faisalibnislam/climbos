import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound, redirect } from "next/navigation";
import { ButtonLink } from "@/components/ui";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import type { AccountOption } from "@/lib/ads";
import { PageHeader, PageSkeleton } from "../../page-header";
import { CampaignBuilder } from "../campaign-builder";

export const metadata: Metadata = { title: "New ad campaign" };

type Props = { params: Promise<{ slug: string }> };

export default function NewCampaign(props: Props) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <NewContent {...props} />
    </Suspense>
  );
}

async function NewContent({ params }: Props) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  if (ws.role === "viewer") redirect(`/app/${slug}/ads`);
  const supabase = await createClient();
  const [{ data: accounts }, { data: cap }] = await Promise.all([
    supabase.from("ad_accounts").select("id, platform, name, currency, external_account_id, status").eq("workspace_id", ws.id).eq("status", "active").order("created_at"),
    supabase.from("ad_spend_caps").select("monthly_cap_minor, currency").eq("workspace_id", ws.id).maybeSingle(),
  ]);
  if (!accounts?.length) redirect(`/app/${slug}/ads/accounts`);
  return (
    <>
      <PageHeader title="New ad campaign" subtitle="Build it here; the owner approves the exact budget, cap, dates, audience and ads before anything runs." actions={<ButtonLink href={`/app/${slug}/ads`} variant="secondary">Back to ads</ButtonLink>} />
      <div className="p-6">
        <CampaignBuilder slug={slug} accounts={accounts as AccountOption[]} monthlyCap={cap ? { minor: Number(cap.monthly_cap_minor), currency: String(cap.currency) } : null} />
      </div>
    </>
  );
}
