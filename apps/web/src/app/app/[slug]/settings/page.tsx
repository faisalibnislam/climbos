import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { Card } from "@/components/ui";
import { IconArrowRight } from "@/components/icons";
import { aiStatus } from "@/lib/ai";
import { loadProfile, logoUrl, timeZoneOptions } from "@/lib/business-profile";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageHeader, PageSkeleton } from "../page-header";
import { ProfileForm } from "./profile-form";

export const metadata: Metadata = { title: "Business profile" };

export default function Settings({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <SettingsContent params={params} />
    </Suspense>
  );
}

async function SettingsContent({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const [data, ai] = await Promise.all([loadProfile(supabase, ws.id), aiStatus(supabase, ws.id)]);
  const logo = data?.logo_path ? logoUrl(data.logo_path) : null;

  return (
    <>
      <PageHeader
        title="Business profile"
        subtitle="The first thing climbOS reads. The more specific, the better the plan."
        actions={
          <Link href={`/app/${slug}/connections`} className="flex items-center gap-1 text-[13px] text-fg-2 hover:text-fg">
            Connected accounts <IconArrowRight />
          </Link>
        }
      />
      <div className="p-6">
        <ProfileForm
          slug={slug}
          readOnly={ws.role === "viewer"}
          timeZones={timeZoneOptions()}
          canRename={ws.role === "owner"}
          workspaceId={ws.id}
          logo={data?.logo_path && logo ? { path: data.logo_path, url: logo } : null}
          colors={data?.brand_colors ?? []}
          initial={{
            business_name: ws.name,
            website: data?.website_url ?? "",
            business_model: data?.business_model ?? "",
            offerings: data?.offerings ?? "",
            customers: data?.customers ?? "",
            locations: (data?.locations ?? []).join(", "),
            channels: (data?.channels ?? []).join(", "),
            goal: data?.goal ?? "",
            sender_name: data?.sender_name ?? "",
            postal_address: data?.postal_address ?? "",
            time_zone: data?.time_zone ?? "",
          }}
          defaultSenderName={ws.name}
        />
        <Card className="mt-6 flex max-w-2xl flex-col gap-1 p-4">
          <h2 className="text-[13px] font-medium">AI</h2>
          <p className="text-xs text-fg-3">
            {ai.access.kind === "own"
              ? `AI runs on your own ${ai.access.label} key, so it uses no credits.`
              : ai.access.kind === "included"
                ? "AI is included and paid with credits. Each button shows its cost before it runs."
                : "AI features are coming soon for your workspace."}{" "}
            {ai.access.kind === "off"
              ? null
              : `Today: ${ai.usedToday.toLocaleString("en-GB")} of ${ai.cap.toLocaleString("en-GB")} credits' worth used · ${ai.balance.toLocaleString("en-GB")} credits left.`}
          </p>
        </Card>
      </div>
    </>
  );
}

