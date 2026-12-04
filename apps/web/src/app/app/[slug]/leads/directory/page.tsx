import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { Combobox, EmptyState, Field, InfoTip, PageBody, Section, buttonClass, inputClass } from "@/components/ui";
import { IconSearch } from "@/components/icons";
import { directoryStatus, searchDirectory, type DirectoryFilters } from "@/lib/directory";
import { CLIMBOS_LOCAL } from "@/lib/supabase/env";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../page-header";
import { DirectoryResults } from "./directory-results";
import { LocalDirectory } from "./search/local-directory";
import { SourceTiles } from "../source-tiles";

export const metadata: Metadata = { title: "Directory" };

type SP = Promise<Record<string, string | string[] | undefined>>;

// Places customers can search. People in the EU, EEA, UK and Switzerland aren't in the results at all.
const COUNTRIES: [string, string][] = [
  ["US", "United States"], ["CA", "Canada"], ["AU", "Australia"], ["NZ", "New Zealand"], ["IN", "India"], ["SG", "Singapore"],
  ["AE", "United Arab Emirates"], ["IL", "Israel"], ["ZA", "South Africa"], ["NG", "Nigeria"], ["MX", "Mexico"], ["BR", "Brazil"],
  ["AR", "Argentina"], ["CO", "Colombia"], ["CL", "Chile"], ["PH", "Philippines"], ["JP", "Japan"], ["KR", "South Korea"],
  ["HK", "Hong Kong"], ["MY", "Malaysia"], ["ID", "Indonesia"], ["PK", "Pakistan"], ["TR", "Türkiye"], ["SA", "Saudi Arabia"],
];

const FIELDS = ["q", "company", "title", "city", "state", "country"] as const;

export default function DirectoryPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: SP }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} rows={4} header={false} label="Loading the Directory" />}>
      {/* The Mac app gets the Apollo-style people search; the website keeps this page. */}
      {CLIMBOS_LOCAL ? <LocalDirectory params={params} /> : <Content params={params} searchParams={searchParams} />}
    </Suspense>
  );
}

const one = (v: string | string[] | undefined, max = 100) => (Array.isArray(v) ? v[0] : v)?.trim().slice(0, max) ?? "";

async function Content({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: SP }) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();

  const f: DirectoryFilters = {};
  for (const k of FIELDS) {
    const v = one(sp[k]);
    if (v) f[k] = v;
  }
  const afterRaw = one(sp.after, 20);
  const after = /^\d{1,18}$/.test(afterRaw) ? Number(afterRaw) : null;
  const searched = Object.keys(f).length > 0 || after !== null;
  // The status and the search start together (A2); a search is wasted only when staff turned the Directory off.
  const [statusRes, searchRes] = await Promise.allSettled([directoryStatus(ws.id), searched ? searchDirectory(ws.id, f, after) : Promise.resolve(null)]);
  if (statusRes.status === "rejected") throw statusRes.reason;
  const status = statusRes.value;
  if (!status?.enabled) notFound();
  // A failed search goes to the error boundary with a retry, not to an empty list.
  if (searchRes.status === "rejected") throw searchRes.reason;
  const result = searchRes.value;

  const base = `/app/${slug}/leads/directory`;
  const query = new URLSearchParams(Object.entries(f) as [string, string][]);
  const last = result?.hits.at(-1)?.person_id;
  const nextHref = result?.more && last ? `${base}?${new URLSearchParams([...query, ["after", String(last)]])}` : null;
  const firstHref = after ? `${base}${query.size ? `?${query}` : ""}` : null;
  const canAdd = ws.role !== "viewer";
  const left = status.monthly_cap === null ? null : Math.max(0, status.monthly_cap - status.used_this_month);

  return (
    <PageBody>
      <SourceTiles slug={slug} current="directory" directory b2b={false} />
      <Section
        title="climbOS Directory"
        description={`Business people from public sources, with full email and phone when you add them${left === null ? "." : `: ${left.toLocaleString("en-GB")} more this month.`}`}
        actions={<InfoTip label="About these contacts">They join as business contacts without consent, so outreach to them needs an approved campaign that follows the country rules.</InfoTip>}
      >
        <form action={base} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" role="search">
          <Field label="Name, title or company" className="sm:col-span-2 lg:col-span-1">
            <span className="relative block">
              <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-3" />
              <input name="q" defaultValue={f.q} placeholder="Ana Lee" className={`${inputClass} pl-8`} />
            </span>
          </Field>
          <Field label="Company or website">
            <input name="company" defaultValue={f.company} placeholder="acme.com" className={inputClass} />
          </Field>
          <Field label="Job title">
            <input name="title" defaultValue={f.title} placeholder="Head of marketing" className={inputClass} />
          </Field>
          <Field label="City">
            <input name="city" defaultValue={f.city} placeholder="Austin" className={inputClass} />
          </Field>
          <Field label="State or region">
            <input name="state" defaultValue={f.state} placeholder="Texas" className={inputClass} />
          </Field>
          <Field label="Country">
            <Combobox
              name="country"
              defaultValue={f.country ?? ""}
              placeholder="Any country"
              clearable
              options={COUNTRIES.map(([code, label]) => ({ value: code, label, keywords: code }))}
            />
          </Field>
          <div className="flex flex-wrap items-center gap-2 sm:col-span-2 lg:col-span-3">
            <button type="submit" className={buttonClass("primary")}>
              <IconSearch /> Search the Directory
            </button>
            {searched ? (
              <Link href={base} className={buttonClass("ghost")}>
                Clear
              </Link>
            ) : null}
          </div>
        </form>
      </Section>

      <div className="overflow-hidden rounded-card border border-line bg-surface">
        {!result ? (
          <EmptyState
            icon={<IconSearch />}
            title="Search for business people"
            body="Try a job title and a city, like Head of marketing in Austin, or a company's website."
          />
        ) : result.hits.length === 0 ? (
          <EmptyState
            kind="no-results"
            icon={<IconSearch />}
            title={after ? "No more people" : "Nobody matches that search"}
            body={after ? "That was the last page." : "Try fewer fields, or part of a name or company."}
            action={
              <Link href={after ? (firstHref ?? base) : base} className={buttonClass("secondary")}>
                {after ? "First page" : "Clear search"}
              </Link>
            }
          />
        ) : (
          <DirectoryResults slug={slug} people={result.hits} canAdd={canAdd} />
        )}
      </div>
      {!canAdd ? <p className="text-meta text-fg-2">Only people on the team can add people to your leads.</p> : null}

      {firstHref || nextHref ? (
        <div className="flex justify-center gap-2">
          {firstHref ? (
            <Link href={firstHref} className={buttonClass("secondary", "sm")}>
              First page
            </Link>
          ) : null}
          {nextHref ? (
            <Link href={nextHref} className={buttonClass("secondary", "sm")}>
              Next page
            </Link>
          ) : null}
        </div>
      ) : null}
    </PageBody>
  );
}
