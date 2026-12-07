// First-party website intent on the Leads screens (docs/site-intent.md):
// "From your website" on Leads › Intent (this week's numbers and the latest
// website signals of identified people), and "Website visits" on a company's
// and a person's page (pages, dates and counts). Only visitors who identified
// themselves (a form, or a click from your outreach) are ever named here;
// everyone else is a number.

import Link from "next/link";
import { PAGE_KIND_LABEL, isPageKind } from "@climbos/leads/site";
import { Section } from "@/components/ui";
import { Sparkline } from "@/components/charts";
import { formatDate } from "@/lib/format";
import { must, mustRows } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { Tooltip } from "@/components/ui/tooltip";
import { VisitingCompaniesList, type VisitingCompany } from "./visiting-companies";

const n = (x: number) => x.toLocaleString("en-GB");
const minutes = (s: number) => (s >= 90 ? `${Math.round(s / 60)} min` : `${s} s`);

type Summary = { sites: number; views: number; visitors: number; identified: number; last_event_at: string | null };
type FeedRow = {
  id: string;
  title: string;
  event_at: string | null;
  detected_at: string;
  detail: { band?: string; path?: string } | null;
  contact_id: string | null;
  company_id: string | null;
  contacts: { full_name: string | null; email: string | null } | null;
  companies: { name: string } | null;
};

/** Leads › Intent: this week on the team's websites, and the latest identified visits. */
export async function WebsiteIntentPanel({ slug, workspaceId }: { slug: string; workspaceId: string }) {
  const supabase = await createClient();
  const [summaryRes, feedRes] = await Promise.all([
    supabase.rpc("site_summary", { ws: workspaceId, days: 7 }),
    supabase
      .from("company_signals")
      .select("id, title, event_at, detected_at, detail, contact_id, company_id, contacts(full_name, email), companies(name)")
      .eq("workspace_id", workspaceId)
      .eq("source", "site")
      .eq("status", "active")
      .order("event_at", { ascending: false, nullsFirst: false })
      .limit(8),
  ]);
  const summary = must(summaryRes, "your website numbers", null) as Summary | null;
  if (!summary || !summary.sites) return null;
  const feed = mustRows(feedRes, "website signals") as unknown as FeedRow[];
  const base = `/app/${slug}/leads`;
  return (
    <Section
      title="From your website"
      description={`Last 7 days: ${n(summary.views)} page views, ${n(summary.visitors)} consenting ${summary.visitors === 1 ? "visitor" : "visitors"}, ${n(summary.identified)} known.`}
      card
    >
      {feed.length ? (
        <ul className="flex flex-col divide-y divide-line">
          {feed.map((r) => {
            const who = r.contacts?.full_name || r.contacts?.email || "Someone";
            return (
              <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-2">
                <span className="min-w-0 truncate text-ui">
                  {r.contact_id ? (
                    <Link href={`${base}/contacts/${r.contact_id}`} className="font-medium hover:underline">
                      {who}
                    </Link>
                  ) : (
                    who
                  )}
                  {r.companies && r.company_id ? (
                    <>
                      {" at "}
                      <Link href={`${base}/companies/${r.company_id}?tab=intent`} className="hover:underline">
                        {r.companies.name}
                      </Link>
                    </>
                  ) : null}
                  <span className="text-fg-2"> · {r.title}</span>
                </span>
                <span className="tnum shrink-0 text-meta text-fg-2">
                  {r.detail?.path ? <span className="font-mono">{r.detail.path}</span> : null} {formatDate(r.event_at ?? r.detected_at)}
                </span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-meta text-fg-2">No known visitors yet. People are named only once they send a form on your site or arrive from your outreach email.</p>
      )}
    </Section>
  );
}

/**
 * Leads › Intent: companies visiting the team's websites (visitor reveal, company level only, with consent), with
 * why each is suggested and "Add company to leads". Nothing when no site has it on and nothing was found.
 */
export async function VisitingCompaniesPanel({ slug, workspaceId, canEdit }: { slug: string; workspaceId: string; canEdit: boolean }) {
  const supabase = await createClient();
  const res = await supabase.rpc("site_visiting_companies", { ws: workspaceId, days: 30, max_rows: 25 });
  const v = must(res, "companies visiting your website", null) as { on: boolean; companies: VisitingCompany[]; total: number } | null;
  if (!v || (!v.on && !v.companies.length)) return null;
  const more = v.total > v.companies.length ? ` Showing the strongest ${v.companies.length}.` : "";
  return (
    <Section title="Companies visiting your website" description={`Last 30 days: ${n(v.total)} ${v.total === 1 ? "company" : "companies"}, from consenting visitors only.${more}`} card>
      {v.companies.length ? (
        <VisitingCompaniesList slug={slug} companies={v.companies} canEdit={canEdit} />
      ) : (
        <p className="text-meta text-fg-2">None yet. Companies show once a consenting visitor comes from a company network (not a home, mobile or VPN connection).</p>
      )}
    </Section>
  );
}

type Visits = {
  pages: { path: string; page_kind: string; views: number; seconds: number; days: number; first_at: string; last_at: string; domain: string | null }[];
  days: { day: string; views: number }[];
  totals: { views: number; seconds: number; days: number; people: number; first_at: string | null; last_at: string | null };
  forms: number;
  sites: number;
};

/** A company's or a person's visits to the team's websites: pages, dates and counts. Nothing when the team has no site set up. */
export async function WebsiteVisits({ workspaceId, companyId, contactId }: { workspaceId: string; companyId?: string; contactId?: string }) {
  const supabase = await createClient();
  const res = await supabase.rpc("site_visits", { ws: workspaceId, company: companyId ?? null, contact: contactId ?? null, max_pages: 30 });
  const v = must(res, "website visits", null) as Visits | null;
  if (!v || !v.sites) return null;
  const t = v.totals;
  if (!t.views && !v.forms) {
    return (
      <Section title="Website visits" card>
        <p className="text-meta text-fg-2">None linked yet. Visits are linked once {contactId ? "they send" : "someone here sends"} a form on your site or arrives from your outreach email.</p>
      </Section>
    );
  }
  const people = companyId && t.people > 1 ? ` by ${t.people} people` : "";
  return (
    <Section
      title="Website visits"
      description={`${n(t.views)} page ${t.views === 1 ? "view" : "views"} on ${n(t.days)} ${t.days === 1 ? "day" : "days"}${people}${v.forms ? `, ${v.forms} ${v.forms === 1 ? "form" : "forms"} sent` : ""}. Last ${formatDate(t.last_at)}.`}
      card
    >
      {v.days.length >= 2 ? <Sparkline values={v.days.map((d) => d.views)} label={`Page views per day from ${formatDate(v.days[0]!.day)} to ${formatDate(v.days.at(-1)!.day)}`} className="h-10 w-full" /> : null}
      <table className="w-full table-fixed text-ui">
        <caption className="sr-only">Pages visited</caption>
        <thead>
          <tr className="text-left text-meta text-fg-2">
            <th className="py-1 font-normal">Page</th>
            <th className="w-16 py-1 text-right font-normal">Views</th>
            <th className="hidden w-20 py-1 text-right font-normal sm:table-cell">Time</th>
            <th className="w-28 py-1 text-right font-normal">Last visit</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {v.pages.map((p) => (
            <tr key={p.path}>
              <td className="py-1.5">
                <Tooltip content={p.domain ? `${p.domain}${p.path}` : p.path} className="flex min-w-0 max-w-full">
                  <span className="block truncate font-mono text-code">{p.path}</span>
                </Tooltip>
                <span className="text-meta text-fg-2">
                  {isPageKind(p.page_kind) ? PAGE_KIND_LABEL[p.page_kind] : p.page_kind}
                  {p.days > 1 ? ` · ${p.days} days` : ""}
                </span>
              </td>
              <td className="tnum py-1.5 text-right">{n(p.views)}</td>
              <td className="tnum hidden py-1.5 text-right sm:table-cell">{p.seconds ? minutes(p.seconds) : "–"}</td>
              <td className="tnum py-1.5 text-right">{formatDate(p.last_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Section>
  );
}
