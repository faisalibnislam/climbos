import { Card, Pill, buttonClass } from "@/components/ui";
import { IconArrowUpRight, IconCheck, IconGlobe } from "@/components/icons";
import { livoformConfigured } from "@/lib/livoform";
import { expectedRecords, type DnsRecord } from "@/lib/sending-domains";
import { createClient } from "@/lib/supabase/server";
import { AddDomainForm, DomainActions, LivoformImport } from "./polish-forms";

const LIVOFORM_MESSAGES: Record<string, { tone: "good" | "bad"; text: string }> = {
  connected: { tone: "good", text: "Livoform is connected. Import responses whenever you like." },
  "not-configured": { tone: "bad", text: "Livoform isn't set up on this server yet (LIVOFORM_CLIENT_ID)." },
  expired: { tone: "bad", text: "That took too long. Try connecting again." },
  cancelled: { tone: "bad", text: "Connection cancelled." },
  permission: { tone: "bad", text: "Only owners and editors can connect Livoform." },
  error: { tone: "bad", text: "Livoform didn't accept the connection. Try again." },
};

/** "Connect Livoform" on Customer insights and Landing pages. */
export async function LivoformCard({ slug, workspaceId, canEdit, back, notice }: { slug: string; workspaceId: string; canEdit: boolean; back: "insights" | "pages"; notice?: string }) {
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
        <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-line bg-surface-2 text-[13px] font-semibold text-sage">L</span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="flex flex-wrap items-center gap-2 text-[13px] font-medium">
            Livoform
            {conn ? <Pill tone={conn.status === "connected" ? "good" : "warn"}><IconCheck className="size-3" /> {conn.account_label ?? "Connected"}</Pill> : null}
          </p>
          <p className="text-xs text-fg-2">{purpose}</p>
          {conn && last ? <p className="text-xs text-fg-3">Last import {last.toLocaleDateString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</p> : null}
          {msg ? <p role="status" className={`text-xs ${msg.tone === "good" ? "text-sage" : "text-red"}`}>{msg.text}</p> : null}
        </div>
      </div>
      {!canEdit ? null : conn ? (
        <LivoformImport slug={slug} />
      ) : configured ? (
        <a href={`/api/connections/livoform/start?ws=${encodeURIComponent(slug)}&back=${back}`} className={buttonClass("secondary", "sm", "self-start sm:self-auto")}>
          Connect Livoform <IconArrowUpRight />
        </a>
      ) : (
        <span className="self-start text-xs text-fg-3 sm:max-w-48 sm:self-auto sm:text-right">Connecting arrives once Livoform&apos;s API is switched on for climbOS.</span>
      )}
    </Card>
  );
}

const STATUS: Record<string, { tone: "good" | "warn" | "bad" | "neutral"; label: string }> = {
  verified: { tone: "good", label: "Verified" },
  pending: { tone: "warn", label: "Checking DNS" },
  not_started: { tone: "neutral", label: "Waiting for DNS" },
  failed: { tone: "bad", label: "Failed" },
  temporary_failure: { tone: "warn", label: "Retrying" },
};

type DomainRow = { id: string; domain: string; from_local: string; status: string; records: DnsRecord[]; last_checked_at: string | null };

/** "Sending domain" on the Journeys page: send from your own address instead of the shared one. */
export async function SendingDomainCard({ slug, workspaceId, canEdit }: { slug: string; workspaceId: string; canEdit: boolean }) {
  const supabase = await createClient();
  const { data } = await supabase
    .from("sending_domains")
    .select("id, domain, from_local, status, records, last_checked_at")
    .eq("workspace_id", workspaceId)
    .order("created_at");
  const domains = (data ?? []) as DomainRow[];
  const live = Boolean(process.env.RESEND_API_KEY?.trim());
  const verified = domains.find((d) => d.status === "verified");

  return (
    <Card className="flex flex-col gap-3 p-4">
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-line bg-surface-2 text-fg-3"><IconGlobe /></span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="text-[13px] font-medium">Sending domain</h2>
          <p className="text-xs text-fg-2">
            {verified
              ? `Journeys send from ${verified.from_local}@${verified.domain}.`
              : "Journeys send from the shared climbOS domain with your business name and reply-to address. Verify your own domain to send from your own address, with a higher daily limit."}
          </p>
        </div>
      </div>

      {domains.map((d) => {
        const st = STATUS[d.status] ?? STATUS.pending!;
        const records = d.records.length ? d.records : expectedRecords(d.domain);
        return (
          <div key={d.id} className="flex flex-col gap-2 rounded-md border border-line p-3">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <p className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-[13px]">
                <span className="break-all font-medium">{d.from_local}@{d.domain}</span>
                <Pill tone={st.tone}>{st.label}</Pill>
              </p>
              {canEdit ? <DomainActions slug={slug} id={d.id} canCheck={live} /> : null}
            </div>
            {d.status !== "verified" ? (
              <details className="group text-xs">
                <summary className="cursor-pointer select-none text-fg-2 hover:text-fg">
                  {d.records.length ? "DNS records to add at your domain host" : "The DNS records you'll add (an outline until sending is switched on)"}
                </summary>
                <div className="mt-2 overflow-x-auto">
                  <table className="w-full min-w-[480px] text-left">
                    <thead className="text-fg-3">
                      <tr>
                        <th className="py-1 pr-3 font-medium">Type</th>
                        <th className="py-1 pr-3 font-medium">Name</th>
                        <th className="py-1 font-medium">Value</th>
                      </tr>
                    </thead>
                    <tbody className="font-mono text-[11px]">
                      {records.map((r, i) => (
                        <tr key={i} className="border-t border-line align-top">
                          <td className="py-1.5 pr-3">{r.type}{r.priority !== undefined ? ` ${r.priority}` : ""}</td>
                          <td className="break-all py-1.5 pr-3">{r.name}</td>
                          <td className="break-all py-1.5">{r.value}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {!live ? (
                  <p className="mt-2 text-fg-3">
                    These are the usual records for Resend, which climbOS sends through. The exact values, including your DKIM key, appear here once email sending is switched on for this server.
                  </p>
                ) : null}
              </details>
            ) : null}
          </div>
        );
      })}

      {canEdit && !domains.length ? <AddDomainForm slug={slug} /> : null}
    </Card>
  );
}
