import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PageBody, PageHeader, PageSkeleton, Section } from "@/components/ui";
import { mustRows } from "@/lib/must";
import { CLIMBOS_LOCAL } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";
import { myWorkspaces } from "@/lib/workspaces";
import { AddSiteForm, BandsForm, SiteCard, type SiteValues } from "./websites-ui";

export const metadata: Metadata = { title: "Websites" };

// Admin › Websites (Mac app only, Owner and Admins; docs/site-intent.md): the
// team's own websites, the snippet for each, whether events are arriving,
// consent mode and page rules, and how strong each website signal is.

export default function WebsitesPage() {
  if (!CLIMBOS_LOCAL) notFound();
  return (
    <>
      <PageHeader title="Websites" description="What visitors do on your own sites, once they consent, as buying intent." />
      <PageBody width="form">
        <Suspense fallback={<PageSkeleton tiles={0} rows={3} header={false} label="Loading websites" />}>
          <Websites />
        </Suspense>
      </PageBody>
    </>
  );
}

async function Websites() {
  const supabase = await createClient();
  const workspaces = await myWorkspaces();
  const ids = workspaces.map((w) => w.id);
  const [sitesRes, settingsRes] = await Promise.all([
    supabase
      .from("workspace_sites")
      .select("id, workspace_id, name, domains, site_key, consent_mode, strict, page_rules, add_contacts, form_contacts_daily_max, form_contacts_day, form_contacts_held, retention_days, banner_text, policy_url, last_event_at, relay_error, reveal_companies, reveal_daily_max, reveal_paid")
      .in("workspace_id", ids.length ? ids : ["00000000-0000-0000-0000-000000000000"])
      .is("removed_at", null)
      .order("created_at"),
    supabase.from("intent_settings").select("workspace_id, site_bands").in("workspace_id", ids.length ? ids : ["00000000-0000-0000-0000-000000000000"]),
  ]);
  const sites = mustRows(sitesRes, "your websites") as SiteValues[];
  const bands = new Map((mustRows(settingsRes, "website signal strengths") as { workspace_id: string; site_bands: Record<string, string> }[]).map((r) => [r.workspace_id, r.site_bands]));
  const wsOptions = workspaces.map((w) => ({ value: w.id, label: w.name }));
  const wsName = new Map(workspaces.map((w) => [w.id, w.name]));
  const withSites = workspaces.filter((w) => sites.some((s) => s.workspace_id === w.id));

  return (
    <div className="flex flex-col gap-section">
      {sites.map((s) => (
        <SiteCard key={s.id} site={s} workspaceName={workspaces.length > 1 ? (wsName.get(s.workspace_id) ?? null) : null} />
      ))}
      <Section title={sites.length ? "Add another website" : "Add your website"} description="Your own sites only. Visitors are tied to a person only when they send a form or arrive from your outreach email." card>
        <AddSiteForm workspaces={wsOptions} />
      </Section>
      {withSites.map((w) => (
        <Section key={w.id} title={workspaces.length > 1 ? `Signal strength · ${w.name}` : "Signal strength"} description="How much each kind of visit counts towards buying intent." card>
          <BandsForm workspaceId={w.id} initial={bands.get(w.id) ?? {}} />
        </Section>
      ))}
    </div>
  );
}
