import Link from "next/link";
import { DataTable, Section, Tooltip } from "@/components/ui";
import { shortDate } from "@/components/charts";

// What Google's sync pulls beyond the daily totals (docs/gaps-2026-12.md G33): the searches people find the site
// with, the pages they land on, and where visits come from. From public.google_report (migration 20261228700000).

type SearchRow = { key: string; clicks: number; impressions: number; position: number | null };
type VisitRow = { key: string; sessions: number; users: number; conversions: number };
export type GoogleReport = {
  days: number;
  search: { from: string; to: string } | null;
  analytics: { from: string; to: string } | null;
  queries: SearchRow[];
  search_pages: SearchRow[];
  sources: VisitRow[];
  pages: VisitRow[];
  query_count: number;
  source_count: number;
};

const count = (v: number | string | null | undefined) => <span className="tnum">{Math.round(Number(v ?? 0)).toLocaleString("en-GB")}</span>;
const pagePath = (url: string) => url.replace(/^https?:\/\/[^/]+/, "") || "/";
const span = (w: { from: string; to: string }) => `${shortDate(w.from)} to ${shortDate(w.to)}`;

function SearchTable({ title, rows, label, page = false }: { title: string; rows: SearchRow[]; label: string; page?: boolean }) {
  return (
    <Section title={title}>
      <DataTable
        caption={title}
        rows={rows}
        rowKey={(r) => r.key}
        empty={<p className="px-4 py-6 text-center text-ui text-fg-2">Google reported nothing here in this window.</p>}
        columns={[
          { key: "k", header: label, cell: (r) => <Tooltip content={r.key} className="flex min-w-0"><span className="line-clamp-1 [overflow-wrap:anywhere]">{page ? pagePath(r.key) : r.key}</span></Tooltip> },
          { key: "c", header: "Clicks", align: "right", cell: (r) => count(r.clicks) },
          { key: "i", header: "Shown", align: "right", priority: 2, cell: (r) => count(r.impressions) },
          { key: "p", header: "Place", align: "right", priority: 2, cell: (r) => (r.position == null ? null : <span className="tnum">{Number(r.position).toFixed(1)}</span>) },
        ]}
      />
    </Section>
  );
}

function VisitTable({ title, rows, label }: { title: string; rows: VisitRow[]; label: string }) {
  return (
    <Section title={title}>
      <DataTable
        caption={title}
        rows={rows}
        rowKey={(r) => r.key}
        empty={<p className="px-4 py-6 text-center text-ui text-fg-2">Analytics reported nothing here in this window.</p>}
        columns={[
          { key: "k", header: label, cell: (r) => <Tooltip content={r.key} className="flex min-w-0"><span className="line-clamp-1 [overflow-wrap:anywhere]">{r.key}</span></Tooltip> },
          { key: "s", header: "Visits", align: "right", cell: (r) => count(r.sessions) },
          { key: "u", header: "People", align: "right", priority: 2, cell: (r) => count(r.users) },
          { key: "c", header: "Conversions", align: "right", cell: (r) => count(r.conversions) },
        ]}
      />
    </Section>
  );
}

/** The search and visit breakdowns, each with the window it covers. Nothing when nothing has synced. */
export function GoogleBreakdowns({ report, only }: { report: GoogleReport | null; only?: "visits" }) {
  if (!report || (!report.search && !report.analytics)) return null;
  return (
    <>
      {report.search && only !== "visits" ? (
        <>
          <p className="-mb-3 text-meta text-fg-2">Search Console, {span(report.search)}.</p>
          <div className="grid gap-section lg:grid-cols-2">
            <SearchTable title="What people search for" rows={report.queries} label="Search" />
            <SearchTable title="Pages they find" rows={report.search_pages} label="Page" page />
          </div>
        </>
      ) : null}
      {report.analytics ? (
        <>
          <p className="-mb-3 text-meta text-fg-2">Analytics, {span(report.analytics)}.</p>
          <div className="grid gap-section lg:grid-cols-2">
            <VisitTable title="Where visits come from" rows={report.sources} label="Source / medium" />
            <VisitTable title="Pages they visit" rows={report.pages} label="Page" />
          </div>
        </>
      ) : null}
    </>
  );
}

/** A one-line pointer to Measure, for pages that show part of this. */
export function MeasureLink({ slug }: { slug: string }) {
  return (
    <Link href={`/app/${slug}/measure`} className="text-ui text-sage hover:underline">
      More on Measure
    </Link>
  );
}
