import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { Card, EmptyState, Pill } from "@/components/ui";
import { IconUsers } from "@/components/icons";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { EMAIL_BADGE } from "../companies/score-tone";
import { PageSkeleton } from "../../page-header";
import { ScrollToHash } from "../../scroll-to-hash";
import { DuplicatesBanner } from "../duplicates/banner";

export const metadata: Metadata = { title: "People" };

type Search = Promise<Record<string, string | string[] | undefined>>;

export default function Contacts({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Search }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ContactsContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

const consentLabel = { opted_in: ["Opted in", "good"], customer: ["Customer", "good"], legitimate_interest: ["Business interest", "info"], none: ["No consent yet", "neutral"] } as const;

async function ContactsContent({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Search }) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const { data } = await supabase
    .from("contacts")
    .select("id, full_name, role, email, email_status, consent, company_id, companies(name)")
    .eq("workspace_id", ws.id)
    .order("created_at", { ascending: false })
    .limit(500);

  return (
    <div className="flex flex-col gap-4 p-6">
      <Suspense fallback={null}>
        <DuplicatesBanner slug={slug} workspaceId={ws.id} kind="people" />
      </Suspense>
      {sp.erased === "1" ? (
        <p role="status" className="rounded-lg bg-sage-soft px-4 py-2 text-[13px] text-sage">Person erased. Their details are gone from this workspace.</p>
      ) : null}
      {!data?.length ? (
        <EmptyState icon={<IconUsers />} title="No people yet" body="People appear here when you enrich a company from its website, or when someone fills in one of your forms." />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full min-w-[680px] text-[13px]">
            <thead>
              <tr className="border-b border-line text-left text-xs text-fg-3">
                <th className="px-4 py-2 font-medium">Name</th>
                <th className="px-4 py-2 font-medium">Company</th>
                <th className="px-4 py-2 font-medium">Email</th>
                <th className="px-4 py-2 font-medium">Permission to email</th>
              </tr>
            </thead>
            <tbody>
              {data.map((p) => {
                const [label, tone] = consentLabel[p.consent as keyof typeof consentLabel] ?? consentLabel.none;
                const company = p.companies as unknown as { name: string } | null;
                return (
                  <tr key={p.id} id={`contact-${p.id}`} className="scroll-mt-20 border-b border-line outline-none last:border-0 hover:bg-hover target:bg-sage-soft">
                    <td className="px-4 py-2.5"><Link href={`/app/${slug}/leads/contacts/${p.id}`} className="font-medium hover:underline">{p.full_name || p.email || "Unnamed"}</Link><p className="text-xs text-fg-3">{p.role}</p></td>
                    <td className="px-4 py-2.5">{company && p.company_id ? <Link href={`/app/${slug}/leads/companies/${p.company_id}`} className="hover:underline">{company.name}</Link> : "–"}</td>
                    <td className="px-4 py-2.5">
                      <span className="font-mono text-xs">{p.email ?? "–"}</span>
                      {p.email ? <span className="ml-1.5"><Pill tone={(EMAIL_BADGE[p.email_status ?? "unverified"] ?? EMAIL_BADGE.unverified).tone}>{(EMAIL_BADGE[p.email_status ?? "unverified"] ?? EMAIL_BADGE.unverified).label}</Pill></span> : null}
                    </td>
                    <td className="px-4 py-2.5"><Pill tone={tone}>{label}</Pill></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}
      <ScrollToHash />
    </div>
  );
}
