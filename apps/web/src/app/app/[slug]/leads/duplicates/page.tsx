import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { EmptyState, ErrorText } from "@/components/ui";
import { IconCheck } from "@/components/icons";
import { formatDate } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { CONSENT_LABEL, EMAIL_BADGE } from "../companies/score-tone";
import { PageSkeleton } from "../../page-header";
import { DuplicateGroup, type DuplicateRecord } from "./duplicate-group";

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
  const { data, error } = await supabase.rpc(kind === "companies" ? "duplicate_companies" : "duplicate_contacts", { ws: ws.id, max_groups: 50 });
  const groups = (data ?? []) as Group[];
  const ids = [...new Set(groups.flatMap((g) => g.members))];

  const byId = new Map<string, DuplicateRecord & { created_at: string }>();
  if (ids.length) {
    if (kind === "companies") {
      const { data: rows } = await supabase
        .from("companies")
        .select("id, name, domain, website, phone, email, address, city, postcode, category, fit_score, enriched_at, created_at, contacts(count)")
        .eq("workspace_id", ws.id)
        .in("id", ids);
      for (const c of (rows ?? []) as unknown as CompanyRow[]) byId.set(c.id, companyRecord(slug, c));
    } else {
      const { data: rows } = await supabase
        .from("contacts")
        .select("id, full_name, email, email_status, phone, role, linkedin_url, consent, unsubscribed_at, company_id, companies(name), created_at")
        .eq("workspace_id", ws.id)
        .in("id", ids);
      for (const p of (rows ?? []) as unknown as PersonRow[]) byId.set(p.id, personRecord(slug, p));
    }
  }
  const shown = groups
    .map((g) => ({ ...g, records: g.members.flatMap((m) => byId.get(m) ?? []).sort((a, b) => a.created_at.localeCompare(b.created_at)) }))
    .filter((g) => g.records.length > 1);
  const canEdit = ws.role !== "viewer";
  const tab = (k: "companies" | "people", label: string) => (
    <Link
      href={`/app/${slug}/leads/duplicates${k === "people" ? "?kind=people" : ""}`}
      aria-current={kind === k ? "page" : undefined}
      className={`rounded-full px-2.5 py-1 text-xs ${kind === k ? "bg-fg text-surface" : "bg-hover text-fg-2 hover:text-fg"}`}
    >
      {label}
    </Link>
  );

  return (
    <div className="flex flex-col gap-4 p-4 sm:p-6">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {tab("companies", "Companies")}
          {tab("people", "People")}
        </div>
        <p className="max-w-2xl text-[13px] text-fg-2">
          {kind === "companies"
            ? "Companies with the same website or phone number, or a very similar name in the same place."
            : "People with the same email address or LinkedIn profile, or the same name at the same company."}{" "}
          Merging keeps one record, fills its empty fields from the others and moves everything linked to them. Nothing already in the kept
          record is overwritten, and permission to email is never raised.
        </p>
      </div>
      {error ? <ErrorText>We couldn&apos;t look for duplicates right now. Try again in a minute.</ErrorText> : null}
      {!error && !shown.length ? (
        <EmptyState
          icon={<IconCheck />}
          title={kind === "companies" ? "No duplicate companies" : "No duplicate people"}
          body="Nothing here looks like the same record twice. New duplicates show up here as you find, import and enrich leads."
        />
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
    </div>
  );
}
