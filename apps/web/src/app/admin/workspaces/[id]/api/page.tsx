import type { Metadata } from "next";
import { Suspense } from "react";
import { Card, PageSkeleton, Checkbox, Field, Pill, inputClass } from "@/components/ui";
import { ConnectClaudeAdmin } from "@/components/local/connect-claude";
import { getWorkspaceSetup } from "@/lib/admin";
import { WEBHOOK_EVENTS, WEBHOOK_EVENT_LABELS } from "@/lib/api/spec";
import {
  createWorkspaceWebhook,
  deleteWorkspaceWebhook,
  revealWorkspaceWebhookSecret,
  revokeWorkspaceApiKey,
  sendWorkspaceTestWebhook,
  setWorkspaceWebhookEnabled,
} from "@/app/admin-setup-actions";
import { day, when } from "../../../format";
import { isOwner } from "../../../gate";
import { orNotFound, workspaceId } from "../../../shell";
import { SetupForm } from "../../../setup-form";

// G37 (owner, 2026-12-07): no REST API, a local MCP server only. No new API keys anywhere; the website lists and
// revokes existing keys, and the Mac app shows Connect Claude in their place.
const IN_MAC_APP = process.env.NEXT_PUBLIC_CLIMBOS_DESKTOP === "1";

export const metadata: Metadata = { title: IN_MAC_APP ? "Connect Claude & webhooks" : "API keys & webhooks" };

const deliveryTone = { succeeded: "good", failed: "bad", pending: "warn", sending: "info" } as const;
const isPast = (iso: string | null) => iso !== null && Date.parse(iso) < Date.now();

export default function WorkspaceApi({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} rows={4} />}>
      <ApiContent params={params} />
    </Suspense>
  );
}

async function ApiContent({ params }: { params: Promise<{ id: string }> }) {
  const id = workspaceId((await params).id);
  // Not found shows the not-found page; any other failure throws to admin/error.tsx.
  const setup = await orNotFound(getWorkspaceSetup(id));
  const owner = await isOwner();
  const endpointUrl = new Map(setup.webhook_endpoints.map((e) => [e.id, e.url]));

  return (
    <div className="flex flex-col gap-8 p-gutter">
      {IN_MAC_APP ? (
        // The Mac app has no REST API: Claude connects through the local MCP server instead (G37).
        <section className="max-w-3xl">
          <ConnectClaudeAdmin workspaceId={id} />
        </section>
      ) : (
        <section className="flex min-w-0 flex-col gap-3">
            <div>
              <h2 className="text-section-title">API keys</h2>
              <p className="text-meta text-fg-2">
                New keys aren&apos;t made any more: Claude connects through the Mac app&apos;s Connect Claude. Existing keys can still be revoked.
              </p>
            </div>
            <Card className="overflow-hidden">
              {setup.api_keys.length === 0 ? (
                <p className="px-4 py-6 text-center text-ui text-fg-2">No keys yet.</p>
              ) : (
                <ul>
                  {setup.api_keys.map((k) => {
                    const expired = isPast(k.expires_at);
                    const live = !k.revoked_at && !expired;
                    return (
                      <li key={k.id} className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3 last:border-0 hover:bg-hover">
                        <div className="min-w-0 flex-1">
                          <p className="flex items-center gap-2 truncate text-ui font-medium">
                            {k.name} <span className="font-mono text-meta font-normal text-fg-2">{k.prefix}…</span>
                          </p>
                          <p className="text-meta text-fg-2">
                            Created {day(k.created_at)}
                            {k.created_by_email ? ` by ${k.created_by_email}` : ""}, last used {k.last_used_at ? day(k.last_used_at) : "never"}
                            {k.expires_at ? `, expires ${day(k.expires_at)}` : ""}
                          </p>
                          <div className="mt-1 flex flex-wrap gap-1">
                            {k.scopes.map((s) => (
                              <Pill key={s}>{s}</Pill>
                            ))}
                          </div>
                        </div>
                        {k.revoked_at ? <Pill tone="bad">Revoked</Pill> : expired ? <Pill tone="warn">Expired</Pill> : <Pill tone="good">Active</Pill>}
                        {live ? (
                          <SetupForm action={revokeWorkspaceApiKey} inline size="sm" variant="danger" submit="Revoke" pending="Revoking…" confirm={`Revoke ${k.name}? Anything using it stops working at once.`}>
                            <input type="hidden" name="id" value={k.id} />
                          </SetupForm>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}
            </Card>
        </section>
      )}

      <section className="grid items-start gap-section lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex min-w-0 flex-col gap-3">
          <div>
            <h2 className="text-section-title">Webhooks</h2>
            <p className="text-meta text-fg-2">Signed like Svix and Standard Webhooks. Failed deliveries are retried for about a day and a half.</p>
          </div>
          <Card className="overflow-hidden">
            {setup.webhook_endpoints.length === 0 ? (
              <p className="px-4 py-6 text-center text-ui text-fg-2">No endpoints yet.</p>
            ) : (
              <ul>
                {setup.webhook_endpoints.map((e) => (
                  <li key={e.id} className="flex flex-col gap-2 border-b border-line px-4 py-3 last:border-0">
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-mono text-meta">{e.url}</p>
                        <p className="text-meta text-fg-2">
                          {e.description ? `${e.description}, ` : ""}
                          {e.events.includes("*") ? "All events" : e.events.join(", ")}
                        </p>
                      </div>
                      <Pill tone={e.enabled ? "good" : "neutral"}>{e.enabled ? "On" : "Paused"}</Pill>
                    </div>
                    <div className="flex flex-wrap items-start gap-2">
                      <SetupForm action={setWorkspaceWebhookEnabled} inline size="sm" variant="secondary" submit={e.enabled ? "Pause" : "Turn on"} pending="Saving…">
                        <input type="hidden" name="id" value={e.id} />
                        <input type="hidden" name="enabled" value={e.enabled ? "false" : "true"} />
                      </SetupForm>
                      <SetupForm action={sendWorkspaceTestWebhook} inline size="sm" variant="secondary" submit="Send test event" pending="Queuing…">
                        <input type="hidden" name="id" value={e.id} />
                      </SetupForm>
                      {owner ? (
                        <SetupForm action={revealWorkspaceWebhookSecret} inline size="sm" variant="ghost" submit="Show signing secret" pending="Loading…">
                          <input type="hidden" name="id" value={e.id} />
                        </SetupForm>
                      ) : null}
                      <SetupForm action={deleteWorkspaceWebhook} inline size="sm" variant="danger" submit="Delete" pending="Deleting…" confirm="Delete this endpoint? Deliveries to it stop.">
                        <input type="hidden" name="id" value={e.id} />
                      </SetupForm>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          {setup.webhook_deliveries.length ? (
            <Card className="overflow-hidden">
              <p className="border-b border-line px-4 py-2 text-meta font-medium text-fg-2">Recent deliveries</p>
              <ul>
                {setup.webhook_deliveries.map((d) => (
                  <li key={d.id} className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2 text-ui last:border-0 hover:bg-hover">
                    <span className="font-mono text-meta">{d.event_type}</span>
                    <span className="min-w-0 flex-1 truncate text-meta text-fg-2">{endpointUrl.get(d.endpoint_id)}</span>
                    <span className="text-meta text-fg-2">
                      {when(d.created_at)}
                      {d.attempts > 0 ? `, ${d.attempts} ${d.attempts === 1 ? "try" : "tries"}` : ""}
                      {d.last_status_code ? `, HTTP ${d.last_status_code}` : d.last_error ? `, ${d.last_error}` : ""}
                    </span>
                    <Pill tone={deliveryTone[d.status as keyof typeof deliveryTone] ?? "neutral"}>{d.status}</Pill>
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}
        </div>
        <Card className="flex flex-col gap-3 p-4">
          <div>
            <h2 className="text-section-title">Add a webhook endpoint</h2>
            <p className="text-meta text-fg-2">climbOS POSTs signed JSON to this https address when things happen in the workspace.</p>
          </div>
          {owner ? (
            <SetupForm action={createWorkspaceWebhook} submit="Add endpoint" pending="Adding…">
              <input type="hidden" name="ws" value={id} />
              <Field label="Address">
                <input name="url" type="url" required placeholder="https://example.com/webhooks/climbos" className={inputClass} />
              </Field>
              <Field label="Description" hint="Optional.">
                <input name="description" maxLength={200} placeholder="CRM sync" className={inputClass} />
              </Field>
              <fieldset className="flex flex-col gap-1.5">
                <legend className="mb-1.5 text-ui font-medium">Events</legend>
                {WEBHOOK_EVENTS.map((ev) => (
                  <label key={ev} className="flex items-start gap-2 rounded-control px-1 py-0.5 text-ui hover:bg-hover">
                    <Checkbox name="events" value={ev} defaultChecked className="mt-0.5" />
                    <span>
                      <span className="font-mono text-meta">{ev}</span>
                      <span className="block text-meta text-fg-2">{WEBHOOK_EVENT_LABELS[ev]}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
            </SetupForm>
          ) : (
            <p className="text-meta text-fg-2">Only an Owner or Admin can add endpoints.</p>
          )}
        </Card>
      </section>
    </div>
  );
}
