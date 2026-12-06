import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { timeZoneOptions } from "@/lib/business-profile";
import { senderDefaults } from "@/lib/sender-defaults";
import { createClient } from "@/lib/supabase/server";
import { editable, isRunning, loadCampaign, withChanges } from "../../campaign-data";
import { ScheduleForm } from "./schedule-form";

export const metadata: Metadata = { title: "Schedule" };

export default async function Schedule({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const loaded = await loadCampaign(slug, id);
  if (!loaded) notFound();
  const { ws } = loaded;
  const c = withChanges(loaded.campaign);
  if (c.engine === "legacy") return null;
  const supabase = await createClient();
  const results = await Promise.all([
    supabase.from("outreach_mailboxes").select("id, address, provider, status, daily_limit, capabilities").eq("workspace_id", ws.id).order("address"),
    senderDefaults(ws.id),
  ]);
  // A failed read goes to the error page, never to an empty state.
  for (const r of results) if (r && typeof r === "object" && "error" in r && r.error) throw new Error("Couldn't load this page. Try again.");
  const [{ data: boxes }, sender] = results;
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
        mailboxesLocked={isRunning(c.status)}
      />
    </div>
  );
}
