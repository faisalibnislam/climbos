import { redirect } from "next/navigation";
import type { SearchParams } from "@/lib/leads-filters";
import { withParams } from "@/lib/leads-filters";

// Leads › Intent is a view of Leads › Signals now (owner decision, UX audit 2026-12-02).
// The old address keeps working: it opens Signals on the Intent view with the same filters.
export default async function OldIntent({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SearchParams> }) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  redirect(withParams(`/app/${slug}/leads/signals`, sp, { view: "intent" }));
}
