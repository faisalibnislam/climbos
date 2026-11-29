// CSV export of companies or people. Anything on the do-not-contact list
// (by address or whole domain) is left out, and every person's consent and
// its source are included so the file can't be mistaken for an opt-in list.

import { toCsv } from "@climbos/leads";
import { selectAll } from "@/lib/supabase/paginate";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";

// The API returns at most 1,000 rows a request, so rows are read page by page up to these caps.
const MAX_ROWS = 50_000;
const MAX_SUPPRESSIONS = 500_000;

export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) return new Response("Not found", { status: 404 });
  const kind = new URL(request.url).searchParams.get("kind") === "people" ? "people" : "companies";
  const supabase = await createClient();
  // The whole do-not-contact list: a partial list would let blocked domains into the file.
  const sup = await selectAll(
    (from, to) => supabase.from("suppressions").select("value").eq("workspace_id", ws.id).order("value").range(from, to),
    { max: MAX_SUPPRESSIONS },
  );
  const blocked = new Set(sup.map((s) => s.value));
  const isBlocked = (email: string | null, domain?: string | null) =>
    (!!email && (blocked.has(email.toLowerCase()) || blocked.has(email.toLowerCase().split("@")[1] ?? ""))) || (!!domain && blocked.has(domain));

  let csv: string;
  if (kind === "companies") {
    const data = await selectAll(
      (from, to) =>
        supabase
          .from("companies")
          .select("id, name, website, domain, email, phone, address, city, postcode, country, category, fit_score, enriched_at, created_at")
          .eq("workspace_id", ws.id)
          .order("fit_score", { ascending: false, nullsFirst: false })
          .order("id")
          .range(from, to),
      { max: MAX_ROWS },
    );
    const rows = data.filter((c) => !isBlocked(c.email, c.domain));
    csv = toCsv(
      ["name", "website", "domain", "email", "phone", "address", "city", "postcode", "country", "category", "score", "enriched_at", "created_at"],
      rows.map((c) => [c.name, c.website, c.domain, c.email, c.phone, c.address, c.city, c.postcode, c.country, c.category, c.fit_score, c.enriched_at, c.created_at]),
    );
  } else {
    // contacts_not_suppressed() applies the do-not-contact list in the database; the domain check above covers companies too.
    type Person = { full_name: string | null; email: string | null; email_status: string | null; phone: string | null; role: string | null; seniority: string | null; linkedin_url: string | null; consent: string; consent_source: string | null; company_id: string | null; created_at: string };
    const people = await selectAll<Person>(
      (from, to) =>
        supabase
          .rpc("contacts_not_suppressed", { ws: ws.id })
          // id is selected so the pages can be ordered by it (a function's rows can only be ordered by selected columns).
          .select("id, full_name, email, email_status, phone, role, seniority, linkedin_url, consent, consent_source, company_id, created_at")
          .order("created_at")
          .order("id")
          .range(from, to) as unknown as PromiseLike<{ data: Person[] | null; error: { message: string } | null }>,
      { max: MAX_ROWS },
    );
    const ids = [...new Set(people.map((p) => p.company_id).filter((v): v is string => !!v))];
    const names = new Map<string, { name: string; domain: string | null }>();
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += 200) chunks.push(ids.slice(i, i + 200));
    // A few chunks at a time: up to 50,000 people can name thousands of companies.
    for (let i = 0; i < chunks.length; i += 8) {
      const pages = await Promise.all(
        chunks.slice(i, i + 8).map((chunk) => supabase.from("companies").select("id, name, domain").eq("workspace_id", ws.id).in("id", chunk)),
      );
      for (const { data: cs } of pages) for (const c of cs ?? []) names.set(c.id, { name: c.name, domain: c.domain });
    }
    const rows = people.filter((p) => !isBlocked(p.email, p.company_id ? names.get(p.company_id)?.domain : null));
    csv = toCsv(
      ["full_name", "email", "email_status", "phone", "role", "seniority", "linkedin_url", "company", "consent", "consent_source", "created_at"],
      rows.map((p) => [p.full_name, p.email, p.email_status, p.phone, p.role, p.seniority, p.linkedin_url, p.company_id ? names.get(p.company_id)?.name : null, p.consent, p.consent_source, p.created_at]),
    );
  }
  const date = new Date().toISOString().slice(0, 10);
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${slug}-${kind}-${date}.csv"`,
      "cache-control": "no-store",
    },
  });
}
