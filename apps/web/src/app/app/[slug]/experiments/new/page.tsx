import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../page-header";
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
  const { data: items } = await supabase
    .from("plan_items")
    .select("id, title, status")
    .eq("workspace_id", ws.id)
    .in("status", ["suggested", "accepted"])
    .order("created_at", { ascending: false })
    .order("rank")
    .limit(40);

  return (
    <div className="flex flex-col gap-6 p-6">
      <div>
        <Link href={`/app/${slug}/experiments`} className="text-xs text-fg-3 hover:text-fg">Experiments /</Link>
        <h1 className="text-xl tracking-tight">Plan an experiment</h1>
        <p className="text-[13px] text-fg-2">Decide what you&apos;re testing, what counts as a win and how long it needs, before anything changes.</p>
      </div>
      <NewExperimentForm slug={slug} planItems={(items ?? []).map((i) => ({ id: i.id, title: i.title }))} />
    </div>
  );
}
