import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { decideApproval } from "@/app/actions";
import { Button, EmptyState, Pill } from "@/components/ui";
import { IconCheck, IconInbox, IconX } from "@/components/icons";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageHeader, PageSkeleton } from "../page-header";

export const metadata: Metadata = { title: "Approvals" };

export default function Approvals({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ApprovalsContent params={params} />
    </Suspense>
  );
}

type Approval = {
  id: string;
  kind: string;
  title: string;
  summary: string | null;
  estimated_cost_cents: number;
  status: "pending" | "approved" | "rejected" | "expired";
  created_at: string;
  decided_at: string | null;
};

const statusTone = { pending: "warn", approved: "good", rejected: "bad", expired: "neutral" } as const;
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

async function ApprovalsContent({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const { data } = await supabase
    .from("approvals")
    .select("id, kind, title, summary, estimated_cost_cents, status, created_at, decided_at")
    .eq("workspace_id", ws.id)
    .order("created_at", { ascending: false })
    .limit(100);
  const rows = (data ?? []) as Approval[];
  const pending = rows.filter((r) => r.status === "pending");
  const done = rows.filter((r) => r.status !== "pending");
  const canDecide = ws.role !== "viewer";

  return (
    <>
      <PageHeader
        title="Approvals"
        subtitle="Everything climbOS wants to send or change waits here. Nothing goes live until an owner or editor approves it."
      />
      {rows.length === 0 ? (
        <EmptyState
          icon={<IconInbox />}
          title="Nothing waiting"
          body="When climbOS prepares an email, a post, an ad change or a store change, it appears here with its cost and what it will do."
        />
      ) : (
        <div className="flex flex-col">
          <Section title="Waiting" count={pending.length}>
            {pending.map((a) => (
              <Row key={a.id} a={a}>
                {canDecide ? (
                  <div className="flex gap-1.5 opacity-80 group-hover:opacity-100">
                    <form action={decideApproval}>
                      <input type="hidden" name="id" value={a.id} />
                      <input type="hidden" name="decision" value="reject" />
                      <Button variant="secondary" size="sm" type="submit"><IconX /> Reject</Button>
                    </form>
                    <form action={decideApproval}>
                      <input type="hidden" name="id" value={a.id} />
                      <input type="hidden" name="decision" value="approve" />
                      <Button size="sm" type="submit"><IconCheck /> Approve</Button>
                    </form>
                  </div>
                ) : (
                  <Pill tone="warn">Waiting</Pill>
                )}
              </Row>
            ))}
          </Section>
          {done.length > 0 ? (
            <Section title="Decided" count={done.length}>
              {done.map((a) => (
                <Row key={a.id} a={a}>
                  <Pill tone={statusTone[a.status]}>{a.status[0].toUpperCase() + a.status.slice(1)}</Pill>
                </Row>
              ))}
            </Section>
          ) : null}
        </div>
      )}
    </>
  );
}

function Section({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="sticky top-0 flex items-center gap-2 border-b border-line bg-surface-2 px-6 py-2 text-xs font-medium text-fg-2">
        {title} <span className="tnum rounded-full bg-hover px-1.5 text-[11px]">{count}</span>
      </h2>
      <ul>{children}</ul>
    </section>
  );
}

function Row({ a, children }: { a: Approval; children: React.ReactNode }) {
  return (
    <li className="group flex flex-wrap items-center gap-3 border-b border-line px-6 py-3 hover:bg-hover">
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-medium">{a.title}</p>
        <p className="truncate text-xs text-fg-3">
          {a.kind} · {when(a.created_at)}
          {a.estimated_cost_cents > 0 ? ` · ${(a.estimated_cost_cents / 100).toFixed(2)} spend` : ""}
          {a.summary ? ` · ${a.summary}` : ""}
        </p>
      </div>
      {children}
    </li>
  );
}
