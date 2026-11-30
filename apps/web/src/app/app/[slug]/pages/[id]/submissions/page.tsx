import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { deleteSubmission } from "@/app/page-actions";
import { Card, EmptyState, Pill } from "@/components/ui";
import { IconInbox, IconX } from "@/components/icons";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageHeader, PageSkeleton } from "../../../page-header";

export const metadata: Metadata = { title: "Form responses" };

type Params = Promise<{ slug: string; id: string }>;

export default function Submissions({ params }: { params: Params }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <SubmissionsContent params={params} />
    </Suspense>
  );
}

const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

async function SubmissionsContent({ params }: { params: Params }) {
  const { slug, id } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws || !/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const supabase = await createClient();
  const { data: page } = await supabase.from("landing_pages").select("id, title").eq("id", id).eq("workspace_id", ws.id).maybeSingle();
  if (!page) notFound();
  const { data: rows } = await supabase
    .from("page_submissions")
    .select("id, fields, consent, consent_text, contact_id, created_at")
    .eq("page_id", id)
    .order("created_at", { ascending: false })
    .limit(500);
  const canEdit = ws.role !== "viewer";

  return (
    <>
      <PageHeader
        title="Form responses"
        subtitle={`${page.title}. Each response is also a contact, with the consent wording they saw.`}
        actions={
          <Link href={`/app/${slug}/pages/${id}`} className="text-[13px] font-medium text-sage hover:underline">
            Back to page
          </Link>
        }
      />
      <div className="p-6">
        {!rows?.length ? (
          <EmptyState icon={<IconInbox />} title="No responses yet" body="When someone sends the form on the live page, it shows up here and in your contacts." />
        ) : (
          <Card className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-[13px]">
              <thead>
                <tr className="border-b border-line text-left text-xs text-fg-3">
                  <th className="px-4 py-2 font-medium">When</th>
                  <th className="px-4 py-2 font-medium">Name</th>
                  <th className="px-4 py-2 font-medium">Email and phone</th>
                  <th className="px-4 py-2 font-medium">Message</th>
                  <th className="px-4 py-2 font-medium">Consent</th>
                  {canEdit ? <th className="px-4 py-2"><span className="sr-only">Delete</span></th> : null}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const f = r.fields as Record<string, string | undefined>;
                  return (
                    <tr key={r.id} className="border-b border-line align-top last:border-0 hover:bg-hover">
                      <td className="tnum whitespace-nowrap px-4 py-2.5 text-fg-2">{when(r.created_at)}</td>
                      <td className="px-4 py-2.5 font-medium">{f.name || "–"}</td>
                      <td className="px-4 py-2.5">
                        {f.email ? <a href={`mailto:${f.email}`} className="block hover:underline">{f.email}</a> : null}
                        {f.phone ? <span className="block text-fg-2">{f.phone}</span> : null}
                        {r.contact_id ? (
                          <Link href={`/app/${slug}/leads/contacts`} className="text-xs text-sage hover:underline">In contacts</Link>
                        ) : null}
                      </td>
                      <td className="max-w-80 px-4 py-2.5 whitespace-pre-wrap text-fg-2">{f.message || "–"}</td>
                      <td className="px-4 py-2.5">
                        {r.consent ? <Pill tone="good">Opted in</Pill> : <Pill>No consent</Pill>}
                        {r.consent && r.consent_text ? <p className="mt-1 max-w-56 text-xs text-fg-2">&ldquo;{r.consent_text}&rdquo;</p> : null}
                      </td>
                      {canEdit ? (
                        <td className="px-2 py-2">
                          <form action={deleteSubmission}>
                            <input type="hidden" name="slug" value={slug} />
                            <input type="hidden" name="id" value={r.id} />
                            <button type="submit" aria-label="Delete this response" className="grid size-7 place-items-center rounded-md text-fg-3 hover:bg-red-soft hover:text-red">
                              <IconX />
                            </button>
                          </form>
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card>
        )}
      </div>
    </>
  );
}
