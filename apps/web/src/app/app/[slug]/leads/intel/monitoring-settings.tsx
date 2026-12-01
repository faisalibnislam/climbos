// Leads › Scoring: monitoring rules and alerts (intelligence step 4). What the
// scheduled checks watch and how often, which alerts fire and how strong they
// must be. Only the Owner and Admins change them; Members read them.

import { SIGNAL_CATEGORIES, CATEGORY_LABEL, cleanAlertRules, cleanMonitor } from "@climbos/leads/intel";
import { Section } from "@/components/ui";
import { createClient } from "@/lib/supabase/server";
import { AlertFeedsForm } from "./alert-feeds-form";
import { MonitoringForm } from "./monitoring-settings-form";

export async function MonitoringSection({ slug, workspaceId, canAdmin }: { slug: string; workspaceId: string; canAdmin: boolean }) {
  const supabase = await createClient();
  const [settingsRes, listsRes, topicsRes, companiesRes] = await Promise.all([
    supabase.from("intent_settings").select("monitor, alert_rules, keywords, alert_feeds").eq("workspace_id", workspaceId).maybeSingle(),
    supabase.from("lead_lists").select("id, name").eq("workspace_id", workspaceId).order("name").limit(200),
    supabase.from("intent_topics").select("id, name, kind").or(`workspace_id.is.null,workspace_id.eq.${workspaceId}`).in("kind", ["industry", "problem", "service", "product", "competitor"]).is("archived_at", null).order("name").limit(300),
    // Companies to pick from for "always watch": the 300 with the best opportunity score.
    supabase.from("company_scores").select("company_id, companies!inner(name)").eq("workspace_id", workspaceId).order("opportunity", { ascending: false, nullsFirst: false }).limit(300),
  ]);
  const monitor = cleanMonitor(settingsRes.data?.monitor);
  // Chosen companies: their names, for the chips.
  const chosen = monitor.companies.length
    ? ((await supabase.from("companies").select("id, name").eq("workspace_id", workspaceId).in("id", monitor.companies)).data ?? [])
    : [];
  return (
    <Section title="Monitoring and alerts" description="What the scheduled checks watch and how often, and which events alert you.">
      <MonitoringForm
        slug={slug}
        workspaceId={workspaceId}
        canAdmin={canAdmin}
        initial={{ monitor, alerts: cleanAlertRules(settingsRes.data?.alert_rules), keywords: (settingsRes.data?.keywords as string[] | null) ?? [] }}
        lists={(listsRes.data ?? []) as { id: string; name: string }[]}
        topics={(topicsRes.data ?? []) as { id: string; name: string }[]}
        companies={chosen as { id: string; name: string }[]}
        companyOptions={((companiesRes.data ?? []) as unknown as { company_id: string; companies: { name: string } | { name: string }[] }[]).map((r) => ({
          id: r.company_id,
          name: Array.isArray(r.companies) ? (r.companies[0]?.name ?? "") : r.companies.name,
        }))}
        categories={SIGNAL_CATEGORIES.filter((c) => c !== "other").map((c) => ({ id: c, label: CATEGORY_LABEL[c] }))}
      />
      <div className="mt-6">
        <AlertFeedsForm slug={slug} canAdmin={canAdmin} initial={((settingsRes.data as { alert_feeds?: string[] | null } | null)?.alert_feeds ?? []) as string[]} />
      </div>
    </Section>
  );
}
