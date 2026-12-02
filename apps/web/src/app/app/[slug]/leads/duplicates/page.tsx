import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { EmptyState, InfoTip, PageBody, SegmentedLinks } from "@/components/ui";
import { must, mustRows } from "@/lib/must";
import { IconCheck } from "@/components/icons";
import { formatDate } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { CONSENT_LABEL, EMAIL_BADGE } from "../companies/score-tone";
import { PageSkeleton } from "../../page-header";
import { MERGE_LOG_COLUMNS, UNDO_NOTE, type WorkspaceMerge } from "@/lib/merge-log";
import { DuplicateGroup, type DuplicateRecord } from "./duplicate-group";
import { MergeLog, type MergeLogEntry } from "./merge-log";

export const metadata: Metadata = { title: "Duplicates" };

type Params = Promise<{ slug: string }>;
type Search = Promise<Record<string, string | string[] | undefined>>;
type Group = { members: string[]; reasons: string[]; confidence: number | string };

export default function Duplicates({ params, searchParams }: { params: Params; searchParams: Search }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <DuplicatesContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

type CompanyRow = {
  id: string;
  name: string;
  domain: string | null;
  website: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  postcode: string | null;
  category: string | null;
  fit_score: number | null;
  enriched_at: string | null;
  created_at: string;
  contacts: { count: number }[];
};

type PersonRow = {
  id: string;
  full_name: string | null;
  email: string | null;
  email_status: string | null;
  phone: string | null;
  role: string | null;
  linkedin_url: string | null;
  consent: string;
  unsubscribed_at: string | null;
  company_id: string | null;
  companies: { name: string } | null;
  created_at: string;
};

const COMPANY_LABELS = ["Website", "Phone", "Email", "Address", "Category", "People", "Score", "Enriched", "Added"];
const PERSON_LABELS = ["Company", "Email", "Phone", "Role", "LinkedIn", "Permission to email", "Added"];

function companyRecord(slug: string, c: CompanyRow): DuplicateRecord & { created_at: string } {
  const people = c.contacts?.[0]?.count ?? 0;
  return {
    id: c.id,
    title: c.name,
    href: `/app/${slug}/leads/companies/${c.id}`,
    created_at: c.created_at,
    values: [
      c.domain ?? c.website ?? "",
      c.phone ?? "",
      c.email ?? "",
      [c.address, c.city, c.postcode].filter(Boolean).join(", "),
      c.category ?? "",
      people ? String(people) : "",
      c.fit_score == null ? "" : String(c.fit_score),
      c.enriched_at ? formatDate(c.enriched_at) : "",
      formatDate(c.created_at),
    ],
  };
}

function personRecord(slug: string, p: PersonRow): DuplicateRecord & { created_at: string } {
  const status = p.email ? (EMAIL_BADGE[p.email_status ?? "unverified"] ?? EMAIL_BADGE.unverified!).label : "";
  return {
    id: p.id,
    title: p.full_name || p.email || "Unnamed",
    href: `/app/${slug}/leads/contacts/${p.id}`,
    created_at: p.created_at,
    values: [
      p.companies?.name ?? "",
      p.email ? `${p.email} (${status.toLowerCase()})` : "",
      p.phone ?? "",
      p.role ?? "",
      p.linkedin_url ? p.linkedin_url.replace(/^https:\/\/www\./, "") : "",
      p.unsubscribed_at ? "Unsubscribed" : (CONSENT_LABEL[p.consent] ?? p.consent),
      formatDate(p.created_at),
    ],
  };
}

/** The record to keep to start with: the most filled-in one, the oldest if that's a tie. */
function mostComplete(records: (DuplicateRecord & { created_at: string })[]): string {
  const filled = (r: DuplicateRecord) => r.values.filter(Boolean).length;
  return [...records].sort((a, b) => filled(b) - filled(a) || a.created_at.localeCompare(b.created_at))[0]!.id;
}

async function DuplicatesContent({ params, searchParams }: { params: Params; searchParams: Search }) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const kind = sp.kind === "people" ? "people" : "companies";
  const supabase = await createClient();
  const [groupsRes, logRes, membersRes] = await Promise.all([
    supabase.rpc(kind === "companies" ? "duplicate_companies" : "duplicate_contacts", { ws: ws.id, max_groups: 50 }),
    supabase.from("merge_log").select(MERGE_LOG_COLUMNS).eq("workspace_id", ws.id).eq("kind", kind).order("merged_at", { ascending: false }).limit(25),
    supabase.rpc("workspace_member_profiles", { ws: ws.id }),
  ]);
  const groups = must(groupsRes, "duplicates", []) as Group[];
  // The merge log is a side panel: if it can't load, the groups still show.
  const people = new Map(((membersRes.data ?? []) as { id: string; full_name: string | null; email: string | null }[]).map((p) => [p.id, p.full_name || p.email]));
  const log: MergeLogEntry[] = ((logRes.data ?? []) as WorkspaceMerge[]).map((m) => ({
    ...m,
    merged_by_name: m.merged_by ? (people.get(m.merged_by) ?? null) : null,
    undone_by_name: m.undone_by ? (people.get(m.undone_by) ?? null) : null,
  }));
  const ids = [...new Set(groups.flatMap((g) => g.members))];

  const byId = new Map<string, DuplicateRecord & { created_at: string }>();
  if (ids.length) {
    if (kind === "companies") {
      const rows = mustRows(
        await supabase
          .from("companies")
          .select("id, name, domain, website, phone, email, address, city, postcode, category, fit_score, enriched_at, created_at, contacts(count)")
          .eq("workspace_id", ws.id)
          .in("id", ids),
        "the duplicate companies",
      );
      for (const c of rows as unknown as CompanyRow[]) byId.set(c.id, companyRecord(slug, c));
    } else {
      const rows = mustRows(
        await supabase
          .from("contacts")
          .select("id, full_name, email, email_status, phone, role, linkedin_url, consent, unsubscribed_at, company_id, companies(name), created_at")
          .eq("workspace_id", ws.id)
          .in("id", ids),
        "the duplicate people",
      );
      for (const p of rows as unknown as PersonRow[]) byId.set(p.id, personRecord(slug, p));
    }
  }
  const shown = groups
    .map((g) => ({ ...g, records: g.members.flatMap((m) => byId.get(m) ?? []).sort((a, b) => a.created_at.localeCompare(b.created_at)) }))
    .filter((g) => g.records.length > 1);
  const canEdit = ws.role !== "viewer";
  const base = `/app/${slug}/leads/duplicates`;

  return (
    <PageBody>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <h2 className="text-section-title">Duplicates</h2>
            <p className="text-meta text-fg-2">
              {kind === "companies" ? "Companies with the same website or phone, or a very similar name in one place." : "People with the same email or LinkedIn profile, or the same name at one company."}
            </p>
          </div>
          <SegmentedLinks
            aria-label="Duplicate companies or people"
            items={[
              { href: base, label: "Companies", active: kind === "companies" },
              { href: `${base}?kind=people`, label: "People", active: kind === "people" },
            ]}
          />
        </div>
        <p className="flex items-center gap-1 text-meta text-fg-2">
          Merging keeps one record and fills its gaps from the others.
          <InfoTip label="What merging does">Everything linked to the others moves to the one you keep. Nothing already in it is overwritten, and permission to email is never raised. {UNDO_NOTE}</InfoTip>
        </p>
      </div>
      {!shown.length ? (
        <div className="rounded-card border border-line">
          <EmptyState
            kind="all-done"
            icon={<IconCheck />}
            title={kind === "companies" ? "No duplicate companies" : "No duplicate people"}
            body="Nothing here looks like the same record twice. New ones show up as you find, import and enrich leads."
          />
        </div>
      ) : null}
      {shown.map((g) => (
        <DuplicateGroup
          key={g.records.map((r) => r.id).join()}
          slug={slug}
          kind={kind}
          reasons={g.reasons}
          confidence={Number(g.confidence)}
          labels={kind === "companies" ? COMPANY_LABELS : PERSON_LABELS}
          records={g.records.map(({ id, title, href, values }) => ({ id, title, href, values }))}
          defaultKeep={mostComplete(g.records)}
          canEdit={canEdit}
        />
      ))}
      <MergeLog slug={slug} kind={kind} entries={log} canEdit={canEdit} />
    </PageBody>
  );
}
