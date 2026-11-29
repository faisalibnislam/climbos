import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { Card, EmptyState, buttonClass, inputClass } from "@/components/ui";
import { IconSearch } from "@/components/icons";
import { directoryStatus, searchDirectory, type DirectoryFilters } from "@/lib/directory";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../page-header";
import { DirectoryResults } from "./directory-results";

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
    <Suspense fallback={<PageSkeleton />}>
      <Content params={params} searchParams={searchParams} />
    </Suspense>
  );
}

const one = (v: string | string[] | undefined, max = 100) => (Array.isArray(v) ? v[0] : v)?.trim().slice(0, max) ?? "";

async function Content({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: SP }) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const status = await directoryStatus(ws.id);
  if (!status?.enabled) notFound();

  const f: DirectoryFilters = {};
  for (const k of FIELDS) {
    const v = one(sp[k]);
    if (v) f[k] = v;
  }
  const afterRaw = one(sp.after, 20);
  const after = /^\d{1,18}$/.test(afterRaw) ? Number(afterRaw) : null;
  let result;
  try {
    result = await searchDirectory(ws.id, f, after);
  } catch (e) {
    return <p role="alert" className="m-6 rounded-md bg-red-soft px-3 py-2 text-[13px] text-red">We couldn&apos;t search the directory: {(e as Error).message}</p>;
  }
  const base = `/app/${slug}/leads/directory`;
  const query = new URLSearchParams(Object.entries(f) as [string, string][]);
  const last = result.hits.at(-1)?.person_id;
  const nextHref = result.more && last ? `${base}?${new URLSearchParams([...query, ["after", String(last)]])}` : null;
  const firstHref = after ? `${base}${query.size ? `?${query}` : ""}` : null;
  const canAdd = ws.role !== "viewer";
  const left = status.monthly_cap === null ? null : Math.max(0, status.monthly_cap - status.used_this_month);

  return (
    <div className="flex flex-col gap-4 p-4 sm:p-6">
      <div className="flex flex-col gap-1">
        <h2 className="text-lg">climbOS Directory</h2>
        <p className="text-[13px] text-fg-2">
          Business people from public sources. Search, then add them to your leads with their full email and phone
          {left === null ? ": as many as you like." : `: ${left.toLocaleString("en-GB")} more this month.`} They join with no consent, as business contacts
          from public sources: outreach needs an approved batch that follows the country rules.
        </p>
      </div>

      <form action={base} className="grid gap-2 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_1fr_1fr_1fr_auto]" role="search">
        <div className="relative">
          <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-3" />
          <input name="q" defaultValue={f.q} placeholder="Name, title or company" className={`${inputClass} pl-8`} aria-label="Search" />
        </div>
        <input name="company" defaultValue={f.company} placeholder="Company or domain" className={inputClass} aria-label="Company or domain" />
        <input name="title" defaultValue={f.title} placeholder="Job title" className={inputClass} aria-label="Job title" />
        <input name="city" defaultValue={f.city} placeholder="City" className={inputClass} aria-label="City" />
        <input name="state" defaultValue={f.state} placeholder="State" className={inputClass} aria-label="State or region" />
        <select name="country" defaultValue={f.country ?? ""} className={inputClass} aria-label="Country">
          <option value="">Any country</option>
          {COUNTRIES.map(([code, label]) => (
            <option key={code} value={code}>{label}</option>
          ))}
        </select>
        <button type="submit" className={buttonClass("secondary")}>Search</button>
      </form>

      <Card className="overflow-hidden">
        {result.hits.length === 0 ? (
          <EmptyState
            icon={<IconSearch />}
            title={after ? "No more people" : "Nobody matches"}
            body={after ? "That was the last page." : "Try fewer filters, or part of a name or company."}
          />
        ) : (
          <DirectoryResults slug={slug} people={result.hits} canAdd={canAdd} />
        )}
      </Card>
      {!canAdd ? <p className="text-xs text-fg-3">Viewers can search. Ask an owner or editor to add people to the leads.</p> : null}

      {firstHref || nextHref ? (
        <div className="flex justify-end gap-2">
          {firstHref ? <Link href={firstHref} className={buttonClass("secondary", "sm")}>First page</Link> : null}
          {nextHref ? <Link href={nextHref} className={buttonClass("secondary", "sm")}>Next</Link> : null}
        </div>
      ) : null}
    </div>
  );
}
