import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { OutreachVars, PersonalMessage } from "@climbos/leads/outreach";
import { senderDefaults } from "@/lib/sender-defaults";
import { createClient } from "@/lib/supabase/server";
import { editable, loadCampaign, withChanges } from "../../campaign-data";
import { SequenceEditor, type PreviewPerson, type VariantResults } from "./sequence-editor";

export const metadata: Metadata = { title: "Sequence" };

export default async function Sequence({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const loaded = await loadCampaign(slug, id);
  if (!loaded) notFound();
  const { ws } = loaded;
  const c = withChanges(loaded.campaign);
  if (c.engine === "legacy") return null;
  const supabase = await createClient();
  const sending = c.status === "approved" || c.status === "sending" || c.status === "done";
  const reads = await Promise.all([
    supabase.from("outreach_items").select("id, email, vars, message").eq("batch_id", id).eq("workspace_id", ws.id).order("created_at").limit(25),
    senderDefaults(ws.id),
    sending ? supabase.rpc("outreach_campaign_analytics", { b: id }) : Promise.resolve({ data: null }),
  ]);
  // A failed read goes to the error page, never to an empty state.
  for (const r of reads) if (r && typeof r === "object" && "error" in r && r.error) throw new Error("Couldn't load this page. Try again.");
  const [{ data: people }, sender, analytics] = reads;
  const preview: PreviewPerson[] = ((people ?? []) as { id: string; email: string; vars: OutreachVars; message: PersonalMessage | null }[]).map((p) => ({
    id: p.id,
    label: p.vars?.full_name || p.email,
    vars: p.vars ?? {},
    message: p.message,
  }));
  const results: VariantResults = {};
  for (const s of ((analytics.data as { steps?: { step: number; variant: string; sent: number; replies: number; positive: number }[] } | null)?.steps ?? [])) {
    (results[s.step] ??= []).push({ key: s.variant, sent: s.sent, replies: s.replies, positive: s.positive });
  }
  const winners = Object.fromEntries(Object.entries(c.variant_state).map(([k, v]) => [k, v?.winner ?? null]));

  return (
    <div className="mx-auto w-full max-w-[1200px] p-4 sm:p-6">
      <SequenceEditor
        slug={slug}
        id={id}
        initial={c.steps}
        readOnly={!editable(c.status, ws.role)}
        people={preview}
        footer={{ senderName: sender.sender_name || ws.name, postalAddress: sender.postal_address || "" }}
        results={results}
        winners={winners}
      />
    </div>
  );
}
