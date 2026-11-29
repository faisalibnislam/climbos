import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { enrichCompany } from "@/app/leads-actions";
import { deleteList, rescoreAll } from "@/app/leads-enrich-actions";
import { Button, ButtonLink, Card, EmptyState, Pill, inputClass } from "@/components/ui";
import { IconSpark, IconTarget, IconX } from "@/components/icons";
import { workerEnabled } from "@/lib/jobs";
import { INLINE_ENRICH_MAX } from "@/lib/leads-enrich";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../page-header";
import { AddCompanyForm } from "./add-company-form";
import { BulkBar, RowCheck, SelectAll } from "./bulk-bar";
import { SaveListForm } from "./save-list-form";
import { scoreTone } from "./score-tone";

export const metadata: Metadata = { title: "Companies" };
export const maxDuration = 120;

type Params = Promise<{ slug: string }>;
type Search = Promise<Record<string, string | string[] | undefined>>;

const FILTER_KEYS = ["q", "category", "city", "min_score", "has_email", "enriched"] as const;
type Filters = Partial<Record<(typeof FILTER_KEYS)[number], string>>;
const NO_ID = "00000000-0000-0000-0000-000000000000";

export default function Companies({ params, searchParams }: { params: Params; searchParams: Search }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <CompaniesContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

/** Text for PostgREST filters: drop the characters that have meaning there. */
const safe = (s: string) => s.replace(/[,()*%\\:"']/g, " ").trim().slice(0, 80);

async function CompaniesContent({ params, searchParams }: { params: Params; searchParams: Search }) {
  const { slug } = await params;
  const sp = await searchParams;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");

  const { data: lists } = await supabase.from("lead_lists").select("id, name, kind, filters").eq("workspace_id", ws.id).order("created_at");
  const activeList = lists?.find((l) => l.id === one("list")) ?? null;
  // A saved filter list fills in the filters; anything in the URL wins.
  const filters: Filters = {};
  for (const k of FILTER_KEYS) {
    const v = one(k) || (activeList?.kind === "filter" ? String((activeList.filters as Filters)[k] ?? "") : "");
    if (v) filters[k] = v.slice(0, 100);
  }
  const sort = one("sort") === "new" ? "new" : "score";

  let q = supabase
    .from("companies")
    .select("id, name, domain, website, city, category, email, phone, tech, enriched_at, fit_score, contacts(count)")
    .eq("workspace_id", ws.id);
  if (filters.q && safe(filters.q)) q = q.or(`name.ilike.*${safe(filters.q)}*,domain.ilike.*${safe(filters.q)}*`);
  if (filters.category && safe(filters.category)) q = q.ilike("category", `%${safe(filters.category)}%`);
  if (filters.city && safe(filters.city)) q = q.ilike("city", `%${safe(filters.city)}%`);
  const min = Number(filters.min_score);
  if (filters.min_score && Number.isFinite(min)) q = q.gte("fit_score", Math.max(0, Math.min(100, Math.round(min))));
  if (filters.enriched === "yes") q = q.not("enriched_at", "is", null);
  if (filters.enriched === "no") q = q.is("enriched_at", null);
  if (filters.has_email === "any") q = q.not("email", "is", null);
  if (filters.has_email === "verified") {
    const { data: verified } = await supabase.from("contacts").select("company_id").eq("workspace_id", ws.id).eq("email_status", "valid").not("company_id", "is", null).limit(2000);
    q = q.in("id", [...new Set((verified ?? []).map((v) => v.company_id as string)), NO_ID]);
  }
  if (activeList?.kind === "static") {
    const { data: members } = await supabase.from("lead_list_members").select("company_id").eq("list_id", activeList.id).limit(2000);
    q = q.in("id", [...(members ?? []).map((m) => m.company_id as string), NO_ID]);
  }
  q = sort === "score" ? q.order("fit_score", { ascending: false, nullsFirst: false }).order("created_at", { ascending: false }) : q.order("created_at", { ascending: false });
  const { data: companies } = await q.limit(500);
  const canEdit = ws.role !== "viewer";
  const filtered = Object.keys(filters).length > 0 || !!activeList;
  const listHref = (id?: string) => `/app/${slug}/leads/companies${id ? `?list=${id}` : ""}`;

  return (
    <div className="flex flex-col gap-4 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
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
        <Link href={listHref()} className={`rounded-full px-2.5 py-1 text-xs ${!activeList ? "bg-fg text-surface" : "bg-hover text-fg-2 hover:text-fg"}`}>All companies</Link>
        {(lists ?? []).map((l) => (
          <span key={l.id} className={`inline-flex items-center gap-1 rounded-full py-1 pl-2.5 pr-1.5 text-xs ${activeList?.id === l.id ? "bg-fg text-surface" : "bg-hover text-fg-2"}`}>
            <Link href={listHref(l.id)} className="hover:underline">{l.name}</Link>
            <span className="opacity-60">{l.kind === "filter" ? "filter" : "picked"}</span>
            {canEdit ? (
              <form action={deleteList}>
                <input type="hidden" name="slug" value={slug} />
                <input type="hidden" name="id" value={l.id} />
                <button type="submit" aria-label={`Delete list ${l.name}`} className="grid size-4 place-items-center rounded-full opacity-50 hover:opacity-100"><IconX width={10} height={10} /></button>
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
        <input name="min_score" type="number" min={0} max={100} defaultValue={filters.min_score ?? ""} placeholder="Min score" aria-label="Minimum score" className={`${inputClass} h-8 max-w-28`} />
        <select name="has_email" defaultValue={filters.has_email ?? ""} aria-label="Email" className={`${inputClass} h-8 max-w-44`}>
          <option value="">Any email</option>
          <option value="any">Has company email</option>
          <option value="verified">Has verified person</option>
        </select>
        <select name="enriched" defaultValue={filters.enriched ?? ""} aria-label="Enriched" className={`${inputClass} h-8 max-w-40`}>
          <option value="">Enriched or not</option>
          <option value="yes">Enriched</option>
          <option value="no">Not enriched</option>
        </select>
        <select name="sort" defaultValue={sort} aria-label="Sort" className={`${inputClass} h-8 max-w-36`}>
          <option value="score">Best score</option>
          <option value="new">Newest</option>
        </select>
        <Button size="sm" variant="secondary" type="submit">Filter</Button>
        {filtered ? <Link href={listHref()} className="text-xs text-fg-3 hover:text-fg">Clear</Link> : null}
      </form>
      {canEdit && Object.keys(filters).length ? <SaveListForm slug={slug} filters={filters as Record<string, string>} /> : null}

      {canEdit && companies?.length ? <BulkBar slug={slug} workerOn={workerEnabled()} inlineMax={INLINE_ENRICH_MAX} /> : null}

      {!companies?.length ? (
        <EmptyState
          icon={<IconTarget />}
          title={filtered ? "No companies match" : "No companies yet"}
          body={filtered ? "Try fewer filters." : "Find businesses on the Find tab, import a CSV, or add one by hand above."}
        />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-[13px]">
            <thead>
              <tr className="border-b border-line text-left text-xs text-fg-3">
                {canEdit ? <th className="w-8 py-2 pl-4"><SelectAll /></th> : null}
                <th className="px-4 py-2 font-medium">Company</th>
                <th className="px-4 py-2 font-medium">Score</th>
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
                      <Link href={`/app/${slug}/leads/companies/${c.id}`} className="font-medium hover:underline">{c.name}</Link>
                      <p className="text-xs text-fg-3">{[c.category, c.city, c.domain].filter(Boolean).join(" · ")}</p>
                    </td>
                    <td className="px-4 py-2.5">{score === null ? <span className="text-xs text-fg-3">–</span> : <Pill tone={scoreTone(score)}><span className="tnum">{score}</span></Pill>}</td>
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
      {canEdit && companies?.length ? (
        <form action={rescoreAll} className="flex items-center gap-2 text-xs text-fg-3">
          <input type="hidden" name="slug" value={slug} />
          Scores use your targets on the Scoring page.
          <button type="submit" className="underline hover:text-fg">Re-score all</button>
        </form>
      ) : null}
    </div>
  );
}
