import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { enrichCompany } from "@/app/leads-actions";
import { Button, Card, EmptyState, Pill } from "@/components/ui";
import { IconSpark, IconTarget } from "@/components/icons";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../page-header";
import { AddCompanyForm } from "./add-company-form";

export const metadata: Metadata = { title: "Companies" };
export const maxDuration = 60;

export default function Companies({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <CompaniesContent params={params} />
    </Suspense>
  );
}

async function CompaniesContent({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const { data: companies } = await supabase
    .from("companies")
    .select("id, name, domain, website, city, category, email, phone, tech, enriched_at, contacts(count)")
    .eq("workspace_id", ws.id)
    .order("created_at", { ascending: false })
    .limit(500);
  const canEdit = ws.role !== "viewer";

  return (
    <div className="flex flex-col gap-4 p-6">
      {canEdit ? <AddCompanyForm slug={slug} /> : null}
      {!companies?.length ? (
        <EmptyState icon={<IconTarget />} title="No companies yet" body="Find businesses on the Find tab, or add one by hand above." />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-[13px]">
            <thead>
              <tr className="border-b border-line text-left text-xs text-fg-3">
                <th className="px-4 py-2 font-medium">Company</th>
                <th className="px-4 py-2 font-medium">Contact</th>
                <th className="px-4 py-2 font-medium">People</th>
                <th className="px-4 py-2 font-medium">Tools</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {companies.map((c) => {
                const people = (c.contacts as unknown as { count: number }[])?.[0]?.count ?? 0;
                const tech = (c.tech as { name: string }[] | null) ?? [];
                return (
                  <tr key={c.id} className="group border-b border-line last:border-0 hover:bg-hover">
                    <td className="px-4 py-2.5">
                      <Link href={`/app/${slug}/leads/companies/${c.id}`} className="font-medium hover:underline">{c.name}</Link>
                      <p className="text-xs text-fg-3">{[c.category, c.city, c.domain].filter(Boolean).join(" · ")}</p>
                    </td>
                    <td className="px-4 py-2.5 text-xs text-fg-2">{c.email ?? c.phone ?? "–"}</td>
                    <td className="tnum px-4 py-2.5 text-xs">{people}</td>
                    <td className="px-4 py-2.5">
                      <div className="flex flex-wrap gap-1">{tech.slice(0, 3).map((t) => <Pill key={t.name}>{t.name}</Pill>)}</div>
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {c.enriched_at ? (
                        <Pill tone="good">Enriched</Pill>
                      ) : canEdit && c.website ? (
                        <form action={enrichCompany} className="opacity-70 group-hover:opacity-100">
                          <input type="hidden" name="slug" value={slug} />
                          <input type="hidden" name="id" value={c.id} />
                          <Button size="sm" variant="secondary" type="submit"><IconSpark /> Enrich</Button>
                        </form>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
