import { Card, Pill, buttonClass } from "@/components/ui";
import { IconArrowUpRight, IconCheck, IconGlobe } from "@/components/icons";
import { livoformConfigured } from "@/lib/livoform";
import { createClient } from "@/lib/supabase/server";
import { CLIMBOS_LOCAL } from "@/lib/supabase/env";
import { LivoformImport } from "./polish-forms";

const LIVOFORM_MESSAGES: Record<string, { tone: "good" | "bad"; text: string }> = {
  connected: { tone: "good", text: "Livoform is connected. Import responses whenever you like." },
  "not-configured": { tone: "bad", text: "Connecting Livoform is coming soon." },
  expired: { tone: "bad", text: "That took too long. Try connecting again." },
  cancelled: { tone: "bad", text: "Connection cancelled." },
  permission: { tone: "bad", text: "Only people on the team can connect Livoform." },
  error: { tone: "bad", text: "Livoform didn't accept the connection. Try again." },
};

/** "Connect Livoform" on Customer insights and Landing pages. Not in the Mac app: its engine doesn't connect Livoform
 * yet (connections.rs NOT_YET), so the card would only promise something that can't happen (docs/gaps-2026-12.md G40). */
export async function LivoformCard({ slug, workspaceId, canEdit, back, notice }: { slug: string; workspaceId: string; canEdit: boolean; back: "insights" | "pages"; notice?: string }) {
  if (CLIMBOS_LOCAL) return null;
  const supabase = await createClient();
  const { data: conn } = await supabase
    .from("connections")
    .select("account_label, status, settings")
    .eq("workspace_id", workspaceId)
    .eq("provider", "livoform")
    .maybeSingle();
  const configured = livoformConfigured();
  const msg = notice ? LIVOFORM_MESSAGES[notice] : undefined;
  const last = typeof conn?.settings?.lastImportRunAt === "string" ? new Date(conn.settings.lastImportRunAt) : null;
  const purpose =
    back === "insights"
      ? "Bring survey answers in as feedback, and respondents in as contacts with the consent they gave."
      : "Use Livoform forms, quizzes and surveys on your pages; responses land in your contacts.";

  return (
    <Card className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-control border border-line bg-surface-2 text-ui font-semibold text-sage">L</span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="flex flex-wrap items-center gap-2 text-section-title">
            Livoform
            {conn ? <Pill tone={conn.status === "connected" ? "good" : "warn"}><IconCheck className="size-3" /> {conn.account_label ?? "Connected"}</Pill> : null}
          </p>
          <p className="text-meta text-fg-2">{purpose}</p>
          {conn && last ? <p className="text-meta text-fg-2">Last import {last.toLocaleDateString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</p> : null}
          {msg ? <p role="status" className={`text-meta ${msg.tone === "good" ? "text-sage" : "text-red"}`}>{msg.text}</p> : null}
        </div>
      </div>
      {!canEdit ? null : conn ? (
        <LivoformImport slug={slug} />
      ) : configured ? (
        <a href={`/api/connections/livoform/start?ws=${encodeURIComponent(slug)}&back=${back}`} className={buttonClass("secondary", "sm", "self-start sm:self-auto")}>
          Connect Livoform <IconArrowUpRight />
        </a>
      ) : (
        <span className="self-start sm:self-auto"><Pill>Coming soon</Pill></span>
      )}
    </Card>
  );
}

/**
 * Where journey emails come from, on the Journeys page. Sending domains are
 * set up by climbOS staff from the admin console; customers only see the result.
 */
export async function SendingFromNote({ workspaceId }: { workspaceId: string }) {
  const supabase = await createClient();
  const { data } = await supabase
    .from("sending_domains")
    .select("domain, from_local")
    .eq("workspace_id", workspaceId)
    .eq("status", "verified")
    .order("verified_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (
    <Card className="flex items-start gap-3 p-4">
      <span className="grid size-9 shrink-0 place-items-center rounded-control border border-line bg-surface-2 text-fg-3"><IconGlobe /></span>
      <div className="flex min-w-0 flex-col gap-0.5">
        <h2 className="text-section-title">Sending address</h2>
        <p className="text-meta text-fg-2">
          {data
            ? `Journeys send from ${data.from_local}@${data.domain}.`
            : "Journeys send via climbOS with your business name and reply-to. Ask support to use your own domain."}
        </p>
      </div>
    </Card>
  );
}
