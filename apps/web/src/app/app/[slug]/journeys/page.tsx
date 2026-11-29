import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { Card, EmptyState, Pill } from "@/components/ui";
import { IconMail } from "@/components/icons";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageHeader, PageSkeleton } from "../page-header";
import { CreateJourneyForm } from "./create-journey-form";
import { SendingDomainCard } from "../polish-cards";

export const metadata: Metadata = { title: "Journeys" };

export default function Journeys({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <JourneysContent params={params} />
    </Suspense>
  );
}

const statusTone = { draft: "neutral", active: "good", paused: "warn" } as const;
const statusLabel = { draft: "Draft", active: "On", paused: "Paused" } as const;
const kindLabel: Record<string, string> = {
  welcome: "Welcome",
  abandoned_cart: "Abandoned cart",
  replenishment: "Restock",
  win_back: "Win back",
  review_request: "Review request",
  custom: "Custom",
};

async function JourneysContent({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const [{ data: journeys }, { data: enrollments }, { data: approvals }] = await Promise.all([
    supabase
      .from("journeys")
      .select("id, name, kind, status, activation_approval_id, journey_steps(count)")
      .eq("workspace_id", ws.id)
      .order("created_at", { ascending: false }),
    supabase.from("journey_enrollments").select("journey_id, state").eq("workspace_id", ws.id).limit(10000),
    supabase.from("approvals").select("id").eq("workspace_id", ws.id).eq("kind", "journey.activate").eq("status", "pending"),
  ]);
  const pending = new Set((approvals ?? []).map((a) => a.id));
  const people = new Map<string, { active: number; total: number }>();
  for (const e of enrollments ?? []) {
    const p = people.get(e.journey_id) ?? { active: 0, total: 0 };
    p.total++;
    if (e.state === "active") p.active++;
    people.set(e.journey_id, p);
  }
  const canEdit = ws.role !== "viewer";

  return (
    <>
      <PageHeader
        title="Journeys"
        subtitle="Follow-up emails and review requests to people who agreed to hear from you. Each one goes live only after it's approved."
      />
      <div className="flex flex-col gap-4 p-6">
        {canEdit ? (
          <div id="new-journey" className="scroll-mt-4">
            <CreateJourneyForm slug={slug} />
          </div>
        ) : null}
        {!journeys?.length ? (
          <EmptyState
            icon={<IconMail />}
            title="No journeys yet"
            body="Start from a welcome, abandoned cart, win-back or review request journey, or write your own. Every email carries your address and an unsubscribe link."
          />
        ) : (
          <Card className="overflow-x-auto">
            <table className="w-full min-w-[600px] text-[13px]">
              <thead>
                <tr className="border-b border-line text-left text-xs text-fg-3">
                  <th className="px-4 py-2 font-medium">Journey</th>
                  <th className="px-4 py-2 font-medium">Status</th>
                  <th className="px-4 py-2 text-right font-medium">Steps</th>
                  <th className="px-4 py-2 text-right font-medium">People in it</th>
                </tr>
              </thead>
              <tbody>
                {journeys.map((j) => {
                  const steps = (j.journey_steps as unknown as { count: number }[])[0]?.count ?? 0;
                  const p = people.get(j.id);
                  const waiting = j.activation_approval_id && pending.has(j.activation_approval_id);
                  return (
                    <tr key={j.id} className="border-b border-line last:border-0 hover:bg-hover">
                      <td className="px-4 py-2.5">
                        <Link href={`/app/${slug}/journeys/${j.id}`} className="font-medium hover:underline">{j.name}</Link>
                        <p className="text-xs text-fg-3">{kindLabel[j.kind] ?? j.kind}</p>
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="flex gap-1">
                          <Pill tone={statusTone[j.status as keyof typeof statusTone]}>{statusLabel[j.status as keyof typeof statusLabel]}</Pill>
                          {waiting ? <Pill tone="info">Waiting for approval</Pill> : null}
                        </div>
                      </td>
                      <td className="tnum px-4 py-2.5 text-right">{steps}</td>
                      <td className="tnum px-4 py-2.5 text-right">{p ? `${p.active} active of ${p.total}` : "0"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card>
        )}
        <SendingDomainCard slug={slug} workspaceId={ws.id} canEdit={canEdit} />
      </div>
    </>
  );
}
