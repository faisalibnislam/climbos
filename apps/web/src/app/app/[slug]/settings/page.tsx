import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { Card } from "@/components/ui";
import { aiStatus } from "@/lib/ai";
import { loadProfile, TIME_ZONES } from "@/lib/business-profile";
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

  return (
    <>
      <PageHeader title="Business profile" subtitle="The first thing climbOS reads. The more specific, the better the plan." />
      <div className="p-6">
        <ProfileForm
          slug={slug}
          readOnly={ws.role === "viewer"}
          timeZones={TIME_ZONES}
          initial={{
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

