import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { editable, loadCampaign, withChanges } from "../../campaign-data";
import { SettingsForm } from "./settings-form";

export const metadata: Metadata = { title: "Campaign settings" };

export default async function CampaignSettingsPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const loaded = await loadCampaign(slug, id);
  if (!loaded) notFound();
  const { ws } = loaded;
  const c = withChanges(loaded.campaign);
  if (c.engine === "legacy") return null;
  const supabase = await createClient();
  const { data: custom, error } = await supabase.from("outreach_labels").select("key, name").eq("workspace_id", ws.id).order("name");
  if (error) throw new Error("Couldn't load your labels. Try again.");
  return (
    <div className="w-full max-w-[720px] p-4 sm:p-6">
      <SettingsForm slug={slug} id={id} settings={c.settings} customLabels={(custom ?? []) as { key: string; name: string }[]} readOnly={!editable(c.status, ws.role)} />
    </div>
  );
}
