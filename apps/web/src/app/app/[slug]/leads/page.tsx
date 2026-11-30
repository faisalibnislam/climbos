import type { Metadata } from "next";
import { Suspense } from "react";
import { loadProfile } from "@/lib/business-profile";
import { fundingSearchReady } from "@/lib/jobs";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { FindForm } from "./find-form";

export const metadata: Metadata = { title: "Find leads" };
export const maxDuration = 60;

export default function FindLeads({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <div className="flex flex-col gap-4 p-4 sm:p-6">
      <Suspense fallback={<div className="h-24 skeleton motion-loop rounded-lg bg-hover" />}>
        <FindSection params={params} />
      </Suspense>
    </div>
  );
}

/** Reads the business model so businesses that sell online to other businesses get options that fit them. */
async function FindSection({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  const profile = ws ? await loadProfile(await createClient(), ws.id) : null;
  return <FindForm params={params} model={profile?.business_model ?? null} fundingReady={fundingSearchReady()} />;
}
