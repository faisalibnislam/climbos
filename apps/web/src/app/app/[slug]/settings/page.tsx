import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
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
  const { data } = await supabase
    .from("business_profiles")
    .select("website_url, business_model, offerings, customers, locations, channels, goal")
    .eq("workspace_id", ws.id)
    .maybeSingle();

  return (
    <>
      <PageHeader title="Business profile" subtitle="The first thing Climbos reads. The more specific, the better the plan." />
      <div className="p-6">
        <ProfileForm
          slug={slug}
          readOnly={ws.role === "viewer"}
          initial={{
            website: data?.website_url ?? "",
            business_model: data?.business_model ?? "",
            offerings: data?.offerings ?? "",
            customers: data?.customers ?? "",
            locations: (data?.locations ?? []).join(", "),
            channels: (data?.channels ?? []).join(", "),
            goal: data?.goal ?? "",
          }}
        />
      </div>
    </>
  );
}
