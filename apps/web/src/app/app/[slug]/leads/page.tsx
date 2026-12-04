import { loadProfileTargets } from "@/lib/business-profile-targets";
import type { Metadata } from "next";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { PageBody, Skeleton } from "@/components/ui";
import { loadProfile } from "@/lib/business-profile";
import { directoryEnabled } from "@/lib/directory";
import { fundingSearchReady } from "@/lib/jobs";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { FindForm } from "./find-form";

export const metadata: Metadata = { title: "Find leads" };
export const maxDuration = 60;

type SP = Promise<Record<string, string | string[] | undefined>>;

export default function FindLeads({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: SP }) {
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
        <FindSection params={params} searchParams={searchParams} />
      </Suspense>
    </PageBody>
  );
}

/**
 * Reads the business model (so businesses selling online to businesses get options that fit) and whether the Directory is on.
 * The Directory is the first choice: plain Find opens it when it's on (owner decision 2026-12-04). ?find=map or
 * ?find=funding, or a notification's ?request= for a finished map search, stay here.
 */
async function FindSection({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: SP }) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const ws = await workspaceBySlug(slug);
  const supabase = await createClient();
  // Who buys (the business profile) gives the search its defaults, choices and exclusions.
  const [profile, directory, targets] = await Promise.all([ws ? loadProfile(supabase, ws.id) : null, directoryEnabled(), ws ? loadProfileTargets(supabase, ws.id) : null]);
  if (directory && !sp.find && !sp.request) redirect(`/app/${slug}/leads/directory`);
  return <FindForm model={profile?.business_model ?? null} fundingReady={fundingSearchReady()} directory={directory} targets={targets} />;
}
