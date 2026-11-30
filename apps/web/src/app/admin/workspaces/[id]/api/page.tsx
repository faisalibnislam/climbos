import type { Metadata } from "next";
import { Suspense } from "react";
import { Card, Checkbox, Field, Pill, Select, inputClass } from "@/components/ui";
import { getWorkspaceSetup } from "@/lib/admin";
import { API_SCOPES, RATE_LIMIT_PER_MINUTE, SCOPE_LABELS, WEBHOOK_EVENTS, WEBHOOK_EVENT_LABELS } from "@/lib/api/spec";
import {
  createWorkspaceApiKey,
  createWorkspaceWebhook,
  deleteWorkspaceWebhook,
  revealWorkspaceWebhookSecret,
  revokeWorkspaceApiKey,
  sendWorkspaceTestWebhook,
  setWorkspaceWebhookEnabled,
} from "@/app/admin-setup-actions";
import { day, when } from "../../../format";
import { isOwner } from "../../../gate";
import { LoadError, PageSkeleton } from "../../../shell";
import { SetupForm } from "../../../setup-form";

export const metadata: Metadata = { title: "API keys & webhooks" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const deliveryTone = { succeeded: "good", failed: "bad", pending: "warn", sending: "info" } as const;
const isPast = (iso: string | null) => iso !== null && Date.parse(iso) < Date.now();

export default function WorkspaceApi({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ApiContent params={params} />
    </Suspense>
  );
}

async function ApiContent({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) return <LoadError message="Workspace not found." />;
  let setup;
  try {
    setup = await getWorkspaceSetup(id);
  } catch (e) {
    return <LoadError message={(e as Error).message} />;
  }
  const owner = await isOwner();
  const endpointUrl = new Map(setup.webhook_endpoints.map((e) => [e.id, e.url]));

  return (
    <div className="flex flex-col gap-8 p-6">
      <section className="grid items-start gap-6 lg:grid-cols-[1fr_340px]">
        <div className="flex min-w-0 flex-col gap-3">
          <div>
            <h2 className="text-[15px]">API keys</h2>
            <p className="text-[13px] text-fg-2">
              For the REST API (/api/v1) and the MCP server (/api/mcp). Each key acts on this workspace only and may make {RATE_LIMIT_PER_MINUTE} requests a minute.
            </p>
          </div>
          <Card className="overflow-hidden">
            {setup.api_keys.length === 0 ? (
              <p className="px-4 py-6 text-center text-[13px] text-fg-3">No keys yet.</p>
            ) : (
              <ul>
                {setup.api_keys.map((k) => {
                  const expired = isPast(k.expires_at);
                  const live = !k.revoked_at && !expired;
                  return (
                    <li key={k.id} className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3 last:border-0 hover:bg-hover">
                      <div className="min-w-0 flex-1">
                        <p className="flex items-center gap-2 truncate text-[13px] font-medium">
                          {k.name} <span className="font-mono text-xs font-normal text-fg-3">{k.prefix}…</span>
                        </p>
                        <p className="text-xs text-fg-3">
                          Created {day(k.created_at)}
                          {k.created_by_email ? ` by ${k.created_by_email}` : ""} · Last used {k.last_used_at ? day(k.last_used_at) : "never"}
                          {k.expires_at ? ` · Expires ${day(k.expires_at)}` : ""}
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
        </div>
        <Card className="flex flex-col gap-3 p-4">
          <div>
            <p className="text-[13px] font-medium">Create an API key</p>
            <p className="text-xs text-fg-3">The key is shown once. Pass it to the customer through a secure channel.</p>
          </div>
          {owner ? (
            <SetupForm action={createWorkspaceApiKey} submit="Create key" pending="Creating…">
              <input type="hidden" name="ws" value={id} />
              <Field label="Name">
                <input name="name" required maxLength={80} placeholder="Zapier, Claude, CRM sync" className={inputClass} />
              </Field>
              <fieldset className="flex flex-col gap-1.5">
                <legend className="mb-1.5 text-[13px] font-medium">Permissions</legend>
                {API_SCOPES.map((s) => (
                  <label key={s} className="flex items-start gap-2 rounded-md px-1 py-0.5 text-[13px] hover:bg-hover">
                    <Checkbox name="scopes" value={s} defaultChecked={s === "read"} className="mt-0.5" />
                    <span>
                      <span className="font-mono text-xs">{s}</span>
                      <span className="block text-xs text-fg-3">{SCOPE_LABELS[s]}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
              <Field label="Expires">
                <Select
                  name="expires"
                  defaultValue=""
                  options={[
                    { value: "", label: "Never" },
                    { value: "30", label: "In 30 days" },
                    { value: "90", label: "In 90 days" },
                    { value: "365", label: "In a year" },
                  ]}
                />
              </Field>
            </SetupForm>
          ) : (
            <p className="text-xs text-fg-3">Only platform owners can create keys.</p>
          )}
        </Card>
      </section>

      <section className="grid items-start gap-6 lg:grid-cols-[1fr_340px]">
        <div className="flex min-w-0 flex-col gap-3">
          <div>
            <h2 className="text-[15px]">Webhooks</h2>
            <p className="text-[13px] text-fg-2">Signed like Svix and Standard Webhooks. Failed deliveries are retried for about a day and a half.</p>
          </div>
          <Card className="overflow-hidden">
            {setup.webhook_endpoints.length === 0 ? (
              <p className="px-4 py-6 text-center text-[13px] text-fg-3">No endpoints yet.</p>
            ) : (
              <ul>
                {setup.webhook_endpoints.map((e) => (
                  <li key={e.id} className="flex flex-col gap-2 border-b border-line px-4 py-3 last:border-0">
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-mono text-xs">{e.url}</p>
                        <p className="text-xs text-fg-3">
                          {e.description ? `${e.description} · ` : ""}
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
              <p className="border-b border-line px-4 py-2 text-xs font-medium text-fg-3">Recent deliveries</p>
              <ul>
                {setup.webhook_deliveries.map((d) => (
                  <li key={d.id} className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2 text-[13px] last:border-0 hover:bg-hover">
                    <span className="font-mono text-xs">{d.event_type}</span>
                    <span className="min-w-0 flex-1 truncate text-xs text-fg-3">{endpointUrl.get(d.endpoint_id)}</span>
                    <span className="text-xs text-fg-3">
                      {when(d.created_at)}
                      {d.attempts > 0 ? ` · ${d.attempts} ${d.attempts === 1 ? "try" : "tries"}` : ""}
                      {d.last_status_code ? ` · HTTP ${d.last_status_code}` : d.last_error ? ` · ${d.last_error}` : ""}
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
            <p className="text-[13px] font-medium">Add a webhook endpoint</p>
            <p className="text-xs text-fg-3">climbOS POSTs signed JSON to this https address when things happen in the workspace.</p>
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
                <legend className="mb-1.5 text-[13px] font-medium">Events</legend>
                {WEBHOOK_EVENTS.map((ev) => (
                  <label key={ev} className="flex items-start gap-2 rounded-md px-1 py-0.5 text-[13px] hover:bg-hover">
                    <Checkbox name="events" value={ev} defaultChecked className="mt-0.5" />
                    <span>
                      <span className="font-mono text-xs">{ev}</span>
                      <span className="block text-xs text-fg-3">{WEBHOOK_EVENT_LABELS[ev]}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
            </SetupForm>
          ) : (
            <p className="text-xs text-fg-3">Only platform owners can add endpoints.</p>
          )}
        </Card>
      </section>
    </div>
  );
}
