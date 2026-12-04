import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { deleteSubmission } from "@/app/page-actions";
import { DataTable, EmptyState, PageBody, Pill, type Column } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { ExportCsvButton } from "@/components/export-csv-button";
import { IconInbox, IconX } from "@/components/icons";
import { formatDateTime } from "@/lib/format";
import { myTimeZone } from "@/lib/me";
import { PageDataError, mustRows } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageHeader, PageSkeleton } from "../../../page-header";

export const metadata: Metadata = { title: "Form responses" };

type Params = Promise<{ slug: string; id: string }>;

export default function Submissions({ params }: { params: Params }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} rows={8} />}>
      <SubmissionsContent params={params} />
    </Suspense>
  );
}

type Row = { id: string; fields: Record<string, string | undefined>; consent: boolean; consent_text: string | null; contact_id: string | null; created_at: string };

const LIMIT = 500;

async function SubmissionsContent({ params }: { params: Params }) {
  const { slug, id } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws || !/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [supabase, tz] = await Promise.all([createClient(), myTimeZone()]);
  // The page and its responses at once (responses are scoped to the page by row-level security too).
  const [pageRes, rows] = await Promise.all([
    supabase.from("landing_pages").select("id, title").eq("id", id).eq("workspace_id", ws.id).maybeSingle(),
    supabase
      .from("page_submissions")
      .select("id, fields, consent, consent_text, contact_id, created_at")
      .eq("page_id", id)
      .order("created_at", { ascending: false })
      .limit(LIMIT)
      .then((r) => mustRows(r, "form responses") as Row[]),
  ]);
  if (pageRes.error) throw new PageDataError("this page", pageRes.error);
  const page = pageRes.data;
  if (!page) notFound();
  const canEdit = ws.role !== "viewer";

  const columns: Column<Row>[] = [
    { key: "name", header: "Name", cell: (r) => r.fields.name || null },
    {
      key: "contact",
      header: "Email and phone",
      cell: (r) =>
        r.fields.email || r.fields.phone ? (
          <span className="flex min-w-0 flex-col">
            {r.fields.email ? (
              <a href={`mailto:${r.fields.email}`} className="truncate hover:underline">
                {r.fields.email}
              </a>
            ) : null}
            {r.fields.phone ? <span className="text-meta text-fg-2">{r.fields.phone}</span> : null}
            {r.contact_id ? (
              <Link href={`/app/${slug}/leads/contacts`} className="text-meta text-sage hover:underline">
                In your contacts
              </Link>
            ) : null}
          </span>
        ) : null,
    },
    { key: "message", header: "Message", priority: 3, cell: (r) => (r.fields.message ? <span className="line-clamp-3 max-w-80 whitespace-pre-wrap text-fg-2">{r.fields.message}</span> : null) },
    {
      key: "consent",
      header: "Consent",
      priority: 2,
      cell: (r) => (
        <span className="flex flex-col gap-1">
          {r.consent ? <Pill tone="good">Opted in</Pill> : <Pill>No consent</Pill>}
          {r.consent && r.consent_text ? <span className="max-w-56 text-meta text-fg-2">&ldquo;{r.consent_text}&rdquo;</span> : null}
        </span>
      ),
    },
    { key: "when", header: "When", priority: 2, align: "right", width: "w-44", cell: (r) => <span className="whitespace-nowrap text-fg-2">{formatDateTime(r.created_at, { timeZone: tz })}</span> },
  ];

  return (
    <>
      <PageHeader
        breadcrumb={[
          { label: "Landing pages", href: `/app/${slug}/pages` },
          { label: page.title, href: `/app/${slug}/pages/${id}` },
        ]}
        title="Form responses"
        description="Each response is also a contact, with the consent wording they saw."
        actions={rows.length ? <ExportCsvButton kind="form_responses" slug={slug} id={id} what="responses" /> : undefined}
      />
      <PageBody>
        <DataTable
          caption={`Form responses for ${page.title}`}
          count={rows.length ? `${rows.length.toLocaleString("en-GB")}${rows.length === LIMIT ? "+" : ""} ${rows.length === 1 ? "response" : "responses"}` : undefined}
          columns={columns}
          rows={rows}
          rowKey={(r) => r.id}
          empty={<EmptyState kind="first-run" icon={<IconInbox />} title="No responses yet" body="When someone sends the form on the live page, it shows here and in your contacts." />}
          actions={
            canEdit
              ? (r) => (
                  <form action={deleteSubmission}>
                    <input type="hidden" name="slug" value={slug} />
                    <input type="hidden" name="id" value={r.id} />
                    <SubmitButton variant="ghost" size="sm" className="w-8 px-0" aria-label="Delete this response" icon={<IconX />} />
                  </form>
                )
              : undefined
          }
        />
      </PageBody>
    </>
  );
}
