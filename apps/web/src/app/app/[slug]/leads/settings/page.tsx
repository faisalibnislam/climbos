import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { SCORE_BONUS, SCORE_WEIGHTS } from "@climbos/leads";
import { Card } from "@/components/ui";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../page-header";
import { LeadSettingsForm } from "./settings-form";
import { IntentSettingsSection } from "../intent/intent-settings";

export const metadata: Metadata = { title: "Lead scoring" };
export const maxDuration = 60;

const FACTOR_TEXT: Record<keyof typeof SCORE_WEIGHTS, string> = {
  category: "Their category matches one you sell to",
  location: "They are in one of your locations",
  size: "Team size is in your range (employees from open registries, else people on their site)",
  tech: "They use the tools you look for",
  email: "A verified work email (about half for an unverified one)",
  phone: "A published phone number",
  website: "A website we could read",
};

export default function LeadSettings({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Content params={params} />
    </Suspense>
  );
}

async function Content({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const [{ data: s }, { data: spent }] = await Promise.all([
    supabase.from("lead_settings").select("*").eq("workspace_id", ws.id).maybeSingle(),
    supabase.rpc("enrichment_paid_this_month", { ws: ws.id }),
  ]);
  const join = (v: string[] | null | undefined) => (v ?? []).join(", ");

  return (
    <div className="flex flex-col gap-8 p-6">
    <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
      <div className="flex flex-col gap-4">
        <div>
          <Link href={`/app/${slug}/leads/companies`} className="text-xs text-fg-3 hover:text-fg">Companies /</Link>
          <h2 className="text-lg">Lead scoring</h2>
          <p className="text-[13px] text-fg-2">Tell climbOS what a good lead looks like. Every company gets a score from 0 to 100 with the reasons.</p>
        </div>
        {ws.role === "viewer" ? (
          <p className="text-[13px] text-fg-2">Viewers can see but not change scoring.</p>
        ) : (
          <LeadSettingsForm
            slug={slug}
            isOwner={ws.role === "owner"}
            paidSpent={Number(spent ?? 0)}
            values={{
              categories: join(s?.target_categories),
              locations: join(s?.target_locations),
              tech: join(s?.target_tech),
              minPeople: s?.min_people?.toString() ?? "",
              maxPeople: s?.max_people?.toString() ?? "",
              allowPaid: !!s?.allow_paid_lookups,
              cap: String(s?.monthly_paid_cap_credits ?? 0),
            }}
          />
        )}
      </div>
      <Card className="flex h-fit flex-col gap-2 p-4">
        <p className="text-xs font-medium text-fg-2">How the score adds up</p>
        <ul className="flex flex-col gap-1.5">
          {(Object.keys(SCORE_WEIGHTS) as (keyof typeof SCORE_WEIGHTS)[]).map((k) => (
            <li key={k} className="flex gap-2 text-xs">
              <span className="tnum w-8 shrink-0 text-right text-fg">{SCORE_WEIGHTS[k]}</span>
              <span className="text-fg-2">{FACTOR_TEXT[k]}</span>
            </li>
          ))}
          <li className="flex gap-2 text-xs">
            <span className="tnum w-8 shrink-0 text-right text-fg">+{SCORE_BONUS.hiring}</span>
            <span className="text-fg-2">Bonus: open roles on their public job board (the score still tops out at 100)</span>
          </li>
        </ul>
        <p className="text-xs text-fg-2">Factors without targets give everyone half their points, so they don&apos;t change the order.</p>
      </Card>
    </div>
    <Suspense fallback={null}>
      <IntentSettingsSection slug={slug} workspaceId={ws.id} canEdit={ws.role !== "viewer"} />
    </Suspense>
    </div>
  );
}
