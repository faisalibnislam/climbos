import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { deleteList } from "@/app/leads-enrich-actions";
import { EnrichButton, RescoreButton } from "./enrich-button";
import { Button, ButtonLink, Card, EmptyState, NumberInput, Pill, Select, Tooltip, inputClass } from "@/components/ui";
import { IconTarget, IconX } from "@/components/icons";
import { workerEnabled } from "@/lib/jobs";
import { INLINE_ENRICH_MAX } from "@/lib/leads-enrich";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../page-header";
import { AddCompanyForm } from "./add-company-form";
import { BulkBar, RowCheck, SelectAll } from "./bulk-bar";
import { SaveListForm } from "./save-list-form";
import { DuplicatesBanner } from "../duplicates/banner";
import { scoreTone } from "./score-tone";
import { IntentBadge } from "../intent/intent-badge";
import { IntentFilterFields } from "../intent/intent-filters";
import { intentRange, isIntentFilter, isSignalKind } from "@/lib/intent";

export const metadata: Metadata = { title: "Companies" };
export const maxDuration = 120;

type Params = Promise<{ slug: string }>;
type Search = Promise<Record<string, string | string[] | undefined>>;

const FILTER_KEYS = ["q", "category", "city", "min_score", "has_email", "enriched", "intent", "signal"] as const;
type Filters = Partial<Record<(typeof FILTER_KEYS)[number], string>>;

export default function Companies({ params, searchParams }: { params: Params; searchParams: Search }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <CompaniesContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

type CompanyRow = {
  id: string;
  name: string;
  domain: string | null;
  website: string | null;
  city: string | null;
  category: string | null;
  email: string | null;
  phone: string | null;
  tech: unknown;
  enriched_at: string | null;
  fit_score: number | null;
  intent_score: number | null;
  intent_reasons: unknown;
  hiring: { open_roles?: number; more?: boolean } | null;
  contacts: { count: number }[];
};

/** Text for PostgREST filters: drop the characters that have meaning there. */
const safe = (s: string) => s.replace(/[,()*%\\:"']/g, " ").trim().slice(0, 80);

async function CompaniesContent({ params, searchParams }: { params: Params; searchParams: Search }) {
  const { slug } = await params;
  const sp = await searchParams;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");

  type List = { id: string; name: string; kind: string; filters: unknown };
  const listsQuery = supabase.from("lead_lists").select("id, name, kind, filters").eq("workspace_id", ws.id).order("created_at");
  const sortParam = one("sort");
  const sort = sortParam === "new" || sortParam === "intent" || sortParam === "priority" ? sortParam : "score";

  // A saved filter list fills in the filters; anything in the URL wins. "Has a
  // verified person" and picked lists are inner joins on the embedded rows, so no
  // list of ids travels in the URL.
  const companiesFor = (activeList: List | null) => {
    const filters: Filters = {};
    for (const k of FILTER_KEYS) {
      const v = one(k) || (activeList?.kind === "filter" ? String((activeList.filters as Filters)[k] ?? "") : "");
      if (v) filters[k] = v.slice(0, 100);
    }
    const verified = filters.has_email === "verified";
    const picked = activeList?.kind === "static";
    const columns = [
      "id, name, domain, website, city, category, email, phone, tech, enriched_at, fit_score, intent_score, intent_reasons, hiring, contacts(count)",
      verified ? "verified:contacts!inner(id)" : "",
      picked ? "lead_list_members!inner(list_id)" : "",
    ].filter(Boolean).join(", ");
    let q = supabase.from("companies").select(columns).eq("workspace_id", ws.id);
    if (filters.q && safe(filters.q)) q = q.or(`name.ilike.*${safe(filters.q)}*,domain.ilike.*${safe(filters.q)}*`);
    if (filters.category && safe(filters.category)) q = q.ilike("category", `%${safe(filters.category)}%`);
    if (filters.city && safe(filters.city)) q = q.ilike("city", `%${safe(filters.city)}%`);
    const min = Number(filters.min_score);
    if (filters.min_score && Number.isFinite(min)) q = q.gte("fit_score", Math.max(0, Math.min(100, Math.round(min))));
    if (filters.enriched === "yes") q = q.not("enriched_at", "is", null);
    if (filters.enriched === "no") q = q.is("enriched_at", null);
    if (filters.has_email === "any") q = q.not("email", "is", null);
    if (filters.intent && isIntentFilter(filters.intent)) {
      const [lo, hi] = intentRange(filters.intent);
      q = q.gte("intent_score", lo).lt("intent_score", hi);
    }
    if (filters.signal && isSignalKind(filters.signal)) q = q.contains("intent_kinds", [filters.signal]);
    if (verified) q = q.eq("verified.email_status", "valid").limit(1, { referencedTable: "verified" });
    if (picked) q = q.eq("lead_list_members.list_id", activeList!.id).limit(1, { referencedTable: "lead_list_members" });
    q =
      sort === "score"
        ? q.order("fit_score", { ascending: false, nullsFirst: false }).order("created_at", { ascending: false })
        : sort === "intent"
          ? q.order("intent_score", { ascending: false, nullsFirst: false }).order("fit_score", { ascending: false, nullsFirst: false })
          : sort === "priority"
            ? q.order("intent_priority", { ascending: false }).order("created_at", { ascending: false })
            : q.order("created_at", { ascending: false });
    return { filters, query: q.limit(500) };
  };

  // Without a list in the URL the lists and the companies load at the same time.
  const listParam = one("list");
  let lists: List[] | null;
  let activeList: List | null;
  let filters: Filters;
  let companyRows: unknown[] | null;
  if (listParam) {
    ({ data: lists } = await listsQuery);
    activeList = lists?.find((l) => l.id === listParam) ?? null;
    const c = companiesFor(activeList);
    filters = c.filters;
    ({ data: companyRows } = await c.query);
  } else {
    const c = companiesFor(null);
    filters = c.filters;
    activeList = null;
    [{ data: lists }, { data: companyRows }] = await Promise.all([listsQuery, c.query]);
  }
  const companies = companyRows as CompanyRow[] | null;
  const canEdit = ws.role !== "viewer";
  const filtered = Object.keys(filters).length > 0 || !!activeList;
  const listHref = (id?: string) => `/app/${slug}/leads/companies${id ? `?list=${id}` : ""}`;

  return (
    <div className="flex flex-col gap-4 p-4 sm:p-6">
      <Suspense fallback={null}>
        <DuplicatesBanner slug={slug} workspaceId={ws.id} kind="companies" />
      </Suspense>
      <div className="flex flex-wrap items-end justify-between gap-3">
        {canEdit ? <AddCompanyForm slug={slug} /> : <span />}
        <div className="flex flex-wrap items-center gap-2">
          {canEdit ? <ButtonLink href={`/app/${slug}/leads/import`} variant="secondary" size="sm">Import CSV</ButtonLink> : null}
          <a href={`/app/${slug}/leads/export?kind=companies`} className="text-xs text-fg-2 hover:text-fg hover:underline">Export companies</a>
          <a href={`/app/${slug}/leads/export?kind=people`} className="text-xs text-fg-2 hover:text-fg hover:underline">Export people</a>
          <ButtonLink href={`/app/${slug}/leads/settings`} variant="secondary" size="sm">Scoring</ButtonLink>
        </div>
      </div>

      {/* Saved lists */}
      <div className="flex flex-wrap items-center gap-1.5">
        <Link href={listHref()} className={`rounded-sm px-2.5 py-1 text-xs ${!activeList ? "bg-fg text-surface" : "bg-hover text-fg-2 hover:text-fg"}`}>All companies</Link>
        {(lists ?? []).map((l) => (
          <span key={l.id} className={`inline-flex items-center gap-1 rounded-sm py-1 pl-2.5 pr-1.5 text-xs ${activeList?.id === l.id ? "bg-fg text-surface" : "bg-hover text-fg-2"}`}>
            <Link href={listHref(l.id)} className="hover:underline">{l.name}</Link>
            <span className="opacity-60">{l.kind === "filter" ? "updates itself" : "picked"}</span>
            {canEdit ? (
              <form action={deleteList}>
                <input type="hidden" name="slug" value={slug} />
                <input type="hidden" name="id" value={l.id} />
                <button type="submit" aria-label={`Delete list ${l.name}`} className="grid size-4 place-items-center rounded-xs opacity-50 hover:opacity-100"><IconX width={10} height={10} /></button>
              </form>
            ) : null}
          </span>
        ))}
      </div>

      {/* Filters: a plain GET form, so the URL can be shared */}
      <form className="flex flex-wrap items-end gap-2" action={`/app/${slug}/leads/companies`}>
        {activeList ? <input type="hidden" name="list" value={activeList.id} /> : null}
        <input name="q" defaultValue={filters.q ?? ""} placeholder="Name or domain" aria-label="Search name or domain" className={`${inputClass} h-8 max-w-44`} />
        <input name="category" defaultValue={filters.category ?? ""} placeholder="Category" aria-label="Category" className={`${inputClass} h-8 max-w-32`} />
        <input name="city" defaultValue={filters.city ?? ""} placeholder="City" aria-label="City" className={`${inputClass} h-8 max-w-28`} />
        <NumberInput name="min_score" min={0} max={100} defaultValue={filters.min_score ?? ""} placeholder="Min score" aria-label="Minimum score" className="w-28" />
        <Select
          name="has_email"
          defaultValue={filters.has_email ?? ""}
          aria-label="Email"
          className="w-44"
          options={[
            { value: "", label: "Any email" },
            { value: "any", label: "Has company email" },
            { value: "verified", label: "Has verified person" },
          ]}
        />
        <Select
          name="enriched"
          defaultValue={filters.enriched ?? ""}
          aria-label="Enriched"
          className="w-40"
          options={[
            { value: "", label: "Enriched or not" },
            { value: "yes", label: "Enriched" },
            { value: "no", label: "Not enriched" },
          ]}
        />
        <IntentFilterFields intent={filters.intent} signal={filters.signal} />
        <Select
          name="sort"
          defaultValue={sort}
          aria-label="Sort"
          className="w-44"
          options={[
            { value: "score", label: "Best score" },
            { value: "intent", label: "Highest intent" },
            { value: "priority", label: "Best fit and intent" },
            { value: "new", label: "Newest" },
          ]}
        />
        <Button size="sm" variant="secondary" type="submit">Filter</Button>
        {filtered ? <Link href={listHref()} className="text-xs text-fg-3 hover:text-fg">Clear</Link> : null}
      </form>
      {canEdit && Object.keys(filters).length ? <SaveListForm slug={slug} filters={filters as Record<string, string>} /> : null}

      {canEdit && companies?.length ? <BulkBar slug={slug} workerOn={workerEnabled()} inlineMax={INLINE_ENRICH_MAX} /> : null}

      {!companies?.length ? (
        <EmptyState
          icon={<IconTarget />}
          title={filtered ? "No companies match" : "No companies yet"}
          body={filtered ? "Try fewer filters." : "Find businesses on the Find tab, import a list on the Import tab, or add one by hand above."}
        />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-[13px]">
            <thead>
              <tr className="border-b border-line text-left text-xs text-fg-3">
                {canEdit ? <th className="w-8 py-2 pl-4"><SelectAll /></th> : null}
                <th className="px-4 py-2 font-medium">Company</th>
                <th className="px-4 py-2 font-medium">Score</th>
                <th className="px-4 py-2 font-medium">Intent</th>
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
                const score = c.fit_score as number | null;
                return (
                  <tr key={c.id} className="group border-b border-line last:border-0 hover:bg-hover">
                    {canEdit ? <td className="py-2.5 pl-4"><RowCheck id={c.id} label={c.name} /></td> : null}
                    <td className="px-4 py-2.5">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <Link href={`/app/${slug}/leads/companies/${c.id}`} className="font-medium hover:underline">{c.name}</Link>
                        {c.hiring?.open_roles ? (
                          <Tooltip content={`${c.hiring.open_roles}${c.hiring.more ? "+" : ""} open roles on their job board`}>
                            <span>
                              <Pill tone="good">Hiring</Pill>
                            </span>
                          </Tooltip>
                        ) : null}
                      </span>
                      <p className="text-xs text-fg-2">{[c.category, c.city, c.domain].filter(Boolean).join(" · ")}</p>
                    </td>
                    <td className="px-4 py-2.5">{score === null ? <span className="text-xs text-fg-3">–</span> : <Pill tone={scoreTone(score)}><span className="tnum">{score}</span></Pill>}</td>
                    <td className="px-4 py-2.5"><IntentBadge score={c.intent_score} reasons={c.intent_reasons} /></td>
                    <td className="px-4 py-2.5 text-xs text-fg-2">{c.email ?? c.phone ?? "–"}</td>
                    <td className="tnum px-4 py-2.5 text-xs">{people}</td>
                    <td className="px-4 py-2.5">
                      <div className="flex flex-wrap gap-1">{tech.slice(0, 3).map((t) => <Pill key={t.name}>{t.name}</Pill>)}</div>
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {c.enriched_at ? (
                        <Pill tone="good">Enriched</Pill>
                      ) : canEdit && c.website ? (
                        <div className="opacity-70 group-hover:opacity-100">
                          <EnrichButton slug={slug} id={c.id} label="Enrich" size="sm" compact />
                        </div>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}
      {canEdit && companies?.length ? (
        <RescoreButton slug={slug} />
      ) : null}
    </div>
  );
}
