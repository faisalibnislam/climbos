import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { deleteList } from "@/app/leads-enrich-actions";
import { ButtonLink, Card, EmptyState, Pill } from "@/components/ui";
import { IconUsers } from "@/components/icons";
import { formatDate } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../page-header";
import { SubmitButton } from "@/components/submit-button";

export const metadata: Metadata = { title: "Lead lists" };

export default function LeadLists({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Content params={params} />
    </Suspense>
  );
}

const FILTER_TEXT: Record<string, (v: string) => string> = {
  q: (v) => `name or website has "${v}"`,
  category: (v) => `category "${v}"`,
  city: (v) => `in ${v}`,
  min_score: (v) => `score ${v} or more`,
  has_email: (v) => (v === "verified" ? "has a checked person's email" : "has a company email"),
  enriched: (v) => (v === "yes" ? "enriched" : "not enriched yet"),
};

/** "category "dentist", in Leeds" for a saved filter. */
function describe(filters: Record<string, unknown>): string {
  const parts = Object.entries(filters)
    .filter(([k, v]) => FILTER_TEXT[k] && typeof v === "string" && v)
    .map(([k, v]) => FILTER_TEXT[k]!(v as string));
  return parts.length ? parts.join(", ") : "All companies";
}

async function Content({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const { data: lists } = await supabase
    .from("lead_lists")
    .select("id, name, kind, filters, created_at")
    .eq("workspace_id", ws.id)
    .order("created_at", { ascending: false });
  // One count per hand-picked list, done in the database, so lists of any size are counted right.
  const counts = new Map<string, number>();
  await Promise.all(
    (lists ?? [])
      .filter((l) => l.kind === "static")
      .map(async (l) => {
        const { count } = await supabase
          .from("lead_list_members")
          .select("list_id", { count: "exact", head: true })
          .eq("workspace_id", ws.id)
          .eq("list_id", l.id);
        counts.set(l.id, count ?? 0);
      }),
  );
  const canEdit = ws.role !== "viewer";
  const base = `/app/${slug}/leads`;

  return (
    <div className="flex max-w-4xl flex-col gap-4 p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-xl">
          <h2 className="text-lg">Lists</h2>
          <p className="text-[13px] text-fg-2">
            Groups of companies to work on together, for example in outreach. On Companies, tick companies and press <span className="font-medium text-fg">Add to list</span>, or filter them and press <span className="font-medium text-fg">Save list</span> to keep a list that updates itself.
          </p>
        </div>
        <ButtonLink href={`${base}/companies`} variant="secondary" size="sm">Go to companies</ButtonLink>
      </div>

      {!lists?.length ? (
        <Card>
          <EmptyState
            icon={<IconUsers />}
            title="No lists yet"
            body="Make one from Companies: tick the companies you want and press Add to list."
            action={<ButtonLink href={`${base}/companies`} size="sm">Pick companies</ButtonLink>}
          />
        </Card>
      ) : (
        <Card className="overflow-hidden">
          <ul>
            {lists.map((l) => {
              const picked = l.kind === "static";
              const n = counts.get(l.id) ?? 0;
              return (
                <li key={l.id} className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3 last:border-0 hover:bg-hover">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link href={`${base}/companies?list=${l.id}`} className="truncate text-[13px] font-medium hover:underline">{l.name}</Link>
                      <Pill tone={picked ? "neutral" : "info"}>{picked ? "Picked by hand" : "Updates itself"}</Pill>
                    </div>
                    <p className="truncate text-xs text-fg-2">
                      {picked ? `${n} ${n === 1 ? "company" : "companies"}` : describe((l.filters ?? {}) as Record<string, unknown>)} · made {formatDate(l.created_at)}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <ButtonLink href={`${base}/companies?list=${l.id}`} variant="ghost" size="sm">View</ButtonLink>
                    {canEdit ? <ButtonLink href={`${base}/outreach`} variant="secondary" size="sm">Email this list</ButtonLink> : null}
                    {canEdit ? (
                      <form action={deleteList}>
                        <input type="hidden" name="slug" value={slug} />
                        <input type="hidden" name="id" value={l.id} />
                        <SubmitButton variant="ghost" size="sm" aria-label={`Delete list ${l.name}`} className="text-fg-3 hover:text-red">Delete</SubmitButton>
                      </form>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
      <p className="text-xs text-fg-2">Deleting a list keeps its companies.</p>
    </div>
  );
}
