import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageBody, PageHeader, PageSkeleton } from "@/components/ui";
import { latestOpenPlanItems } from "../../plan/latest-items";
import { NewExperimentForm } from "./new-experiment-form";

export const metadata: Metadata = { title: "New experiment" };

export default function NewExperiment({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <NewExperimentContent params={params} />
    </Suspense>
  );
}

async function NewExperimentContent({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws || ws.role === "viewer") notFound();
  const supabase = await createClient();
  const items = await latestOpenPlanItems(supabase, ws.id, 40);

  return (
    <>
      <PageHeader
        breadcrumb={[{ label: "Experiments", href: `/app/${slug}/experiments` }]}
        title="Plan an experiment"
        description="What you're testing, what counts as a win, and how long to run it."
      />
      <PageBody width="dashboard">
        <NewExperimentForm slug={slug} planItems={items.map((i) => ({ id: i.id, title: i.title }))} />
      </PageBody>
    </>
  );
}
