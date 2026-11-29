import type { Metadata } from "next";
import { Suspense } from "react";
import { Card, Pill, inputClass } from "@/components/ui";
import { getWorkspaceSetup } from "@/lib/admin";
import { expectedRecords } from "@/lib/sending-domains";
import { addWorkspaceDomain, checkWorkspaceDomain, removeWorkspaceDomain } from "@/app/admin-setup-actions";
import { when } from "../../../format";
import { LoadError, PageSkeleton } from "../../../shell";
import { SetupForm } from "../../../setup-form";

export const metadata: Metadata = { title: "Sending domain" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const STATUS: Record<string, { tone: "good" | "warn" | "bad" | "neutral"; label: string }> = {
  verified: { tone: "good", label: "Verified" },
  pending: { tone: "warn", label: "Checking DNS" },
  not_started: { tone: "neutral", label: "Waiting for DNS" },
  failed: { tone: "bad", label: "Failed" },
  temporary_failure: { tone: "warn", label: "Retrying" },
};

export default function WorkspaceEmail({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <EmailContent params={params} />
    </Suspense>
  );
}

async function EmailContent({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) return <LoadError message="Workspace not found." />;
  let setup;
  try {
    setup = await getWorkspaceSetup(id);
  } catch (e) {
    return <LoadError message={(e as Error).message} />;
  }
  const domains = setup.sending_domains;
  const resendOn = Boolean(process.env.RESEND_API_KEY?.trim());

  return (
    <div className="grid items-start gap-6 p-6 lg:grid-cols-[1fr_340px]">
      <div className="flex min-w-0 flex-col gap-3">
        <div>
          <h2 className="text-[15px]">Sending domain</h2>
          <p className="text-[13px] text-fg-2">
            Without one, the workspace&apos;s journeys send from the shared climbOS domain with its business name and reply-to address. A verified domain sends from the
            customer&apos;s own address with a higher daily limit. Send the DNS records to the customer (or add them with their access), then check.
          </p>
          {!resendOn ? <p className="mt-1 text-xs text-amber">RESEND_API_KEY isn&apos;t set here; a platform Resend key under API keys is used if one is saved.</p> : null}
        </div>
        {domains.length === 0 ? (
          <Card>
            <p className="px-4 py-6 text-center text-[13px] text-fg-3">No sending domain yet.</p>
          </Card>
        ) : (
          domains.map((d) => {
            const st = STATUS[d.status] ?? STATUS.pending!;
            const records = d.records.length ? d.records : expectedRecords(d.domain);
            return (
              <Card key={d.id} className="flex flex-col gap-3 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="min-w-0 flex-1 break-all text-[13px] font-medium">
                    {d.from_local}@{d.domain}
                  </p>
                  <Pill tone={st.tone}>{st.label}</Pill>
                </div>
                <p className="text-xs text-fg-3">
                  {d.provider_id ? `Resend id ${d.provider_id}` : "Not registered with Resend yet"}
                  {d.last_checked_at ? ` · Checked ${when(d.last_checked_at)}` : ""}
                </p>
                {d.status !== "verified" ? (
                  <div className="overflow-x-auto">
                    <p className="mb-1 text-xs text-fg-2">{d.records.length ? "DNS records to add at the domain host" : "Usual Resend records (exact values appear once Resend has the domain)"}</p>
                    <table className="w-full min-w-[480px] text-left text-xs">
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
                ) : null}
                <div className="flex flex-wrap gap-2">
                  <SetupForm action={checkWorkspaceDomain} inline size="sm" variant="secondary" submit="Check now" pending="Checking…">
                    <input type="hidden" name="id" value={d.id} />
                    <input type="hidden" name="domain" value={d.domain} />
                    <input type="hidden" name="provider_id" value={d.provider_id ?? ""} />
                  </SetupForm>
                  <SetupForm action={removeWorkspaceDomain} inline size="sm" variant="ghost" submit="Remove" pending="Removing…" confirm={`Remove ${d.domain}? Journeys go back to the shared domain.`}>
                    <input type="hidden" name="id" value={d.id} />
                  </SetupForm>
                </div>
              </Card>
            );
          })
        )}
      </div>
      <Card className="flex flex-col gap-3 p-4">
        <div>
          <p className="text-[13px] font-medium">Add a sending domain</p>
          <p className="text-xs text-fg-3">The customer&apos;s own domain, such as the one their website uses.</p>
        </div>
        <SetupForm action={addWorkspaceDomain} submit="Add domain" pending="Adding…">
          <input type="hidden" name="ws" value={id} />
          <div className="flex flex-col gap-1.5">
            <span className="text-[13px] font-medium">From address</span>
            <div className="flex min-w-0 items-center gap-1">
              <input name="from_local" defaultValue="hello" aria-label="Address before the @" className={`${inputClass.replace("w-full", "w-24")} shrink-0`} autoComplete="off" />
              <span className="text-fg-3">@</span>
              <input name="domain" placeholder="theirbusiness.com" aria-label="Domain" required className={`${inputClass.replace("w-full", "w-0 flex-1")} min-w-0`} autoComplete="off" inputMode="url" />
            </div>
          </div>
        </SetupForm>
      </Card>
    </div>
  );
}
