import type { Metadata } from "next";
import { Suspense } from "react";
import { Card, PageSkeleton, Checkbox, Field, Pill, Select, inputClass } from "@/components/ui";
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
import { orNotFound, workspaceId } from "../../../shell";
import { SetupForm } from "../../../setup-form";

export const metadata: Metadata = { title: "API keys & webhooks" };

// The Mac app's engine has no REST API or MCP server yet (G37), so keys made there would open nothing: it lists and
// revokes existing keys but makes no new ones.
const KEYS_WORK = process.env.NEXT_PUBLIC_CLIMBOS_DESKTOP !== "1";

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
      <section className="grid items-start gap-section lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex min-w-0 flex-col gap-3">
          <div>
            <h2 className="text-section-title">API keys</h2>
            <p className="text-meta text-fg-2">
              {KEYS_WORK
                ? `For the REST API (/api/v1) and the MCP server (/api/mcp). Each key acts on this workspace only and may make ${RATE_LIMIT_PER_MINUTE} requests a minute.`
                : "New keys need a REST API or MCP server in the Mac app, which isn't here yet. Existing keys can still be revoked."}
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
        </div>
        {KEYS_WORK ? (
          <Card className="flex flex-col gap-3 p-4">
            <div>
              <h2 className="text-section-title">Create an API key</h2>
              <p className="text-meta text-fg-2">The key is shown once. Pass it to the customer through a secure channel.</p>
            </div>
            {owner ? (
              <SetupForm action={createWorkspaceApiKey} submit="Create key" pending="Creating…">
                <input type="hidden" name="ws" value={id} />
                <Field label="Name">
                  <input name="name" required maxLength={80} placeholder="Zapier, Claude, CRM sync" className={inputClass} />
                </Field>
                <fieldset className="flex flex-col gap-1.5">
                  <legend className="mb-1.5 text-ui font-medium">Permissions</legend>
                  {API_SCOPES.map((s) => (
                    <label key={s} className="flex items-start gap-2 rounded-control px-1 py-0.5 text-ui hover:bg-hover">
                      <Checkbox name="scopes" value={s} defaultChecked={s === "read"} className="mt-0.5" />
                      <span>
                        <span className="font-mono text-meta">{s}</span>
                        <span className="block text-meta text-fg-2">{SCOPE_LABELS[s]}</span>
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
              <p className="text-meta text-fg-2">Only an Owner or Admin can create keys.</p>
            )}
          </Card>
        ) : null}
      </section>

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
