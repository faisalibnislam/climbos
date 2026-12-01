// The Leads CSV export (companies or people), shared by the Next.js route
// (route.ts) and the desktop app, which builds the file in the window
// (route.desktop.ts). Anything on the do-not-contact list (by address or whole
// domain) is left out, and every person's consent and its source are included
// so the file can't be mistaken for an opt-in list.

import { toCsv } from "@climbos/leads/csv";
import type { SupabaseClient } from "@supabase/supabase-js";
import { selectAll } from "@/lib/supabase/paginate";

// The API returns at most 1,000 rows a request, so rows are read page by page up to these caps.
const MAX_ROWS = 50_000;
const MAX_SUPPRESSIONS = 500_000;

export type LeadsExportKind = "companies" | "people";

/** The CSV for a workspace's companies or people, read through the signed-in person's client. */
export async function buildLeadsCsv(supabase: SupabaseClient, ws: { id: string }, kind: LeadsExportKind): Promise<string> {
  // The whole do-not-contact list (a partial list would let blocked domains into the file), read
  // at the same time as the rows (A3).
  const suppressions = selectAll(
    (from, to) => supabase.from("suppressions").select("value").eq("workspace_id", ws.id).order("value").range(from, to),
    { max: MAX_SUPPRESSIONS },
  );
  const blockedBy = (sup: { value: string }[]) => {
    const blocked = new Set(sup.map((s) => s.value));
    return (email: string | null, domain?: string | null) =>
      (!!email && (blocked.has(email.toLowerCase()) || blocked.has(email.toLowerCase().split("@")[1] ?? ""))) || (!!domain && blocked.has(domain));
  };

  let csv: string;
  if (kind === "companies") {
    const [sup, data] = await Promise.all([
      suppressions,
      selectAll(
        (from, to) =>
          supabase
            .from("companies")
            .select("id, name, website, domain, email, phone, address, city, postcode, country, category, fit_score, enriched_at, created_at")
            .eq("workspace_id", ws.id)
            .order("fit_score", { ascending: false, nullsFirst: false })
            .order("id")
            .range(from, to),
        { max: MAX_ROWS },
      ),
    ]);
    const isBlocked = blockedBy(sup);
    const rows = data.filter((c) => !isBlocked(c.email, c.domain));
    csv = toCsv(
      ["name", "website", "domain", "email", "phone", "address", "city", "postcode", "country", "category", "score", "enriched_at", "created_at"],
      rows.map((c) => [c.name, c.website, c.domain, c.email, c.phone, c.address, c.city, c.postcode, c.country, c.category, c.fit_score, c.enriched_at, c.created_at]),
    );
  } else {
    // contacts_not_suppressed() applies the do-not-contact list in the database; the domain check covers companies too.
    // The company's name and domain come embedded with each person, so there are no follow-up reads.
    type Person = {
      full_name: string | null;
      email: string | null;
      email_status: string | null;
      phone: string | null;
      role: string | null;
      seniority: string | null;
      linkedin_url: string | null;
      consent: string;
      consent_source: string | null;
      company_id: string | null;
      created_at: string;
      companies: { name: string; domain: string | null } | null;
    };
    const COLUMNS = "id, full_name, email, email_status, phone, role, seniority, linkedin_url, consent, consent_source, company_id, created_at";
    const readPeople = (embed: boolean) =>
      selectAll<Person>(
        (from, to) =>
          supabase
            .rpc("contacts_not_suppressed", { ws: ws.id })
            // id is selected so the pages can be ordered by it (a function's rows can only be ordered by selected columns).
            .select(embed ? `${COLUMNS}, companies(name, domain)` : COLUMNS)
            .order("created_at")
            .order("id")
            .range(from, to) as unknown as PromiseLike<{ data: Person[] | null; error: { message: string } | null }>,
        { max: MAX_ROWS },
      );
    // The Mac app's local database server can't embed a table in a function's rows yet: there the
    // companies are read once and joined here instead (same file).
    const withCompanies = readPeople(true).catch(async (e: unknown) => {
      if (!(e instanceof Error) || !/relationship/i.test(e.message)) throw e;
      const [people, companies] = await Promise.all([
        readPeople(false),
        selectAll<{ id: string; name: string; domain: string | null }>(
          (from, to) => supabase.from("companies").select("id, name, domain").eq("workspace_id", ws.id).order("id").range(from, to),
          { max: MAX_ROWS },
        ),
      ]);
      const byId = new Map(companies.map((c) => [c.id, { name: c.name, domain: c.domain }]));
      return people.map((p) => ({ ...p, companies: p.company_id ? (byId.get(p.company_id) ?? null) : null }));
    });
    const [sup, people] = await Promise.all([suppressions, withCompanies]);
    const isBlocked = blockedBy(sup);
    const rows = people.filter((p) => !isBlocked(p.email, p.companies?.domain ?? null));
    csv = toCsv(
      ["full_name", "email", "email_status", "phone", "role", "seniority", "linkedin_url", "company", "consent", "consent_source", "created_at"],
      rows.map((p) => [p.full_name, p.email, p.email_status, p.phone, p.role, p.seniority, p.linkedin_url, p.companies?.name ?? null, p.consent, p.consent_source, p.created_at]),
    );
  }
  return csv;
}
