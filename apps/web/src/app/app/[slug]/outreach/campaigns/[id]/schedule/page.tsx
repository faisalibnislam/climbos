import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { senderDefaults, timeZoneOptions } from "@/lib/business-profile";
import { createClient } from "@/lib/supabase/server";
import { editable, loadCampaign } from "../../campaign-data";
import { ScheduleForm } from "./schedule-form";

export const metadata: Metadata = { title: "Schedule" };

export default async function Schedule({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const loaded = await loadCampaign(slug, id);
  if (!loaded) notFound();
  const { ws, campaign: c } = loaded;
  if (c.engine === "legacy") return null;
  const supabase = await createClient();
  const [{ data: boxes }, sender] = await Promise.all([
    supabase.from("outreach_mailboxes").select("id, address, provider, status, daily_limit, capabilities").eq("workspace_id", ws.id).order("address"),
    senderDefaults(supabase, ws.id),
  ]);
  const zones = timeZoneOptions().map((z) => ({ value: z.value, label: z.label, keywords: z.region }));
  return (
    <div className="w-full max-w-[720px] p-4 sm:p-6">
      <ScheduleForm
        slug={slug}
        id={id}
        settings={c.settings}
        mailboxIds={c.mailbox_ids}
        mailboxes={((boxes ?? []) as { id: string; address: string; provider: string; status: string; daily_limit: number; capabilities: string[] }[]).filter((m) => m.capabilities.includes("send"))}
        zones={zones}
        businessZone={sender.time_zone}
        readOnly={!editable(c.status, ws.role)}
      />
    </div>
  );
}
