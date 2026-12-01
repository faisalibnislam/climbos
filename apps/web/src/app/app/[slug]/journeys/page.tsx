import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { DataTable, EmptyState, PageBody, Pill, type Column } from "@/components/ui";
import { IconMail } from "@/components/icons";
import { must, mustRows } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageHeader, PageSkeleton } from "../page-header";
import { CreateJourneyDialog } from "./create-journey-form";
import { journeySendingOn, SendingStatus } from "./sending-status";

export const metadata: Metadata = { title: "Journeys" };

export default function Journeys({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} title="Journeys" label="Loading your journeys" />}>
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

type JourneyRow = { id: string; name: string; kind: string; status: keyof typeof statusTone; activation_approval_id: string | null; journey_steps: { count: number }[] };

async function JourneysContent({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const [journeysRes, enrollmentsRes, approvalsRes, domainRes] = await Promise.all([
    supabase.from("journeys").select("id, name, kind, status, activation_approval_id, journey_steps(count)").eq("workspace_id", ws.id).order("created_at", { ascending: false }),
    supabase.rpc("journey_enrollment_counts", { ws: ws.id }),
    supabase.from("approvals").select("id").eq("workspace_id", ws.id).eq("kind", "journey.activate").eq("status", "pending"),
    supabase.from("sending_domains").select("domain, from_local").eq("workspace_id", ws.id).eq("status", "verified").order("verified_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  const journeys = mustRows(journeysRes, "journeys") as unknown as JourneyRow[];
  const pending = new Set(mustRows(approvalsRes, "approvals").map((a) => a.id as string));
  const people = new Map((must(enrollmentsRes, "journey counts", []) as { journey_id: string; active: number; total: number }[]).map((e) => [e.journey_id, e]));
  // A missing sending domain is normal; an error here only hides the note.
  const domain = domainRes.data as { domain: string; from_local: string } | null;
  const canEdit = ws.role !== "viewer";

  const columns: Column<JourneyRow>[] = [
    {
      key: "journey",
      header: "Journey",
      cell: (j) => (
        <span className="flex min-w-0 flex-col">
          <Link href={`/app/${slug}/journeys/${j.id}`} className="font-medium hover:underline">
            {j.name}
          </Link>
          <span className="text-meta font-normal text-fg-2">{kindLabel[j.kind] ?? "Custom"}</span>
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      width: "w-56",
      cell: (j) => (
        <span className="flex flex-wrap gap-1">
          <Pill tone={statusTone[j.status] ?? "neutral"}>{statusLabel[j.status] ?? "Draft"}</Pill>
          {j.activation_approval_id && pending.has(j.activation_approval_id) ? <Pill tone="info">Waiting for approval</Pill> : null}
        </span>
      ),
    },
    { key: "steps", header: "Emails", align: "right", width: "w-24", priority: 2, cell: (j) => j.journey_steps?.[0]?.count ?? 0 },
    {
      key: "people",
      header: "People in it",
      align: "right",
      width: "w-36",
      cell: (j) => {
        const p = people.get(j.id);
        return p ? `${p.active.toLocaleString("en-GB")} of ${p.total.toLocaleString("en-GB")}` : "0";
      },
    },
  ];

  return (
    <>
      <PageHeader
        title="Journeys"
        description="Follow-up emails and review requests to people who agreed to hear from you."
        actions={canEdit && journeys.length ? <CreateJourneyDialog slug={slug} /> : null}
      />
      <PageBody>
        <SendingStatus on={journeySendingOn()} />
        <DataTable
          caption="Journeys"
          columns={columns}
          rows={journeys}
          rowKey={(j) => j.id}
          count={journeys.length ? `${journeys.length} ${journeys.length === 1 ? "journey" : "journeys"}` : undefined}
          empty={
            <EmptyState
              icon={<IconMail />}
              title="No journeys yet"
              body="Start from a welcome, win-back or review request, or write your own. You approve each one before it sends."
              action={canEdit ? <CreateJourneyDialog slug={slug} /> : null}
            />
          }
        />
        <p className="text-meta text-fg-2">
          {domain
            ? `Journeys send from ${domain.from_local}@${domain.domain}, with your business name and reply-to address.`
            : "Journeys send through climbOS with your business name and reply-to address. Ask support to send from your own domain."}
        </p>
      </PageBody>
    </>
  );
}
