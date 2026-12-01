import { loadProfileTargets } from "@/lib/business-profile-targets";
import type { Metadata } from "next";
import { Suspense } from "react";
import { PageBody, Skeleton } from "@/components/ui";
import { loadProfile } from "@/lib/business-profile";
import { directoryEnabled } from "@/lib/directory";
import { fundingSearchReady } from "@/lib/jobs";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { FindForm } from "./find-form";

export const metadata: Metadata = { title: "Find leads" };
export const maxDuration = 60;

export default function FindLeads({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <PageBody>
      <Suspense
        fallback={
          <div className="flex flex-col gap-section">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-16 rounded-card" />
              ))}
            </div>
            <Skeleton className="h-28 rounded-card" />
          </div>
        }
      >
        <FindSection params={params} />
      </Suspense>
    </PageBody>
  );
}

/** Reads the business model (so businesses selling online to businesses get options that fit) and whether the Directory is on. */
async function FindSection({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  const supabase = await createClient();
  // Who buys (the business profile) gives the search its defaults, choices and exclusions.
  const [profile, directory, targets] = await Promise.all([ws ? loadProfile(supabase, ws.id) : null, directoryEnabled(), ws ? loadProfileTargets(supabase, ws.id) : null]);
  return <FindForm model={profile?.business_model ?? null} fundingReady={fundingSearchReady()} directory={directory} targets={targets} />;
}
