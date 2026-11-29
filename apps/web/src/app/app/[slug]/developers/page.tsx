import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { deleteWebhookEndpoint, revokeApiKey, setWebhookEndpointEnabled } from "@/app/developer-actions";
import { Button, Card, EmptyState, Pill } from "@/components/ui";
import { IconArrowUpRight, IconSettings } from "@/components/icons";
import { API_SCOPES, RATE_LIMIT_PER_MINUTE, SCOPE_LABELS, WEBHOOK_EVENTS, WEBHOOK_EVENT_LABELS } from "@/lib/api/spec";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageHeader, PageSkeleton } from "../page-header";
import { CreateEndpointForm, CreateKeyForm, EndpointTools, Snippet } from "./forms";

export const metadata: Metadata = { title: "Developers" };

export default function Developers({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <DevelopersContent params={params} />
    </Suspense>
  );
}

type Key = { id: string; name: string; prefix: string; scopes: string[]; created_at: string; last_used_at: string | null; expires_at: string | null; revoked_at: string | null };
type Endpoint = { id: string; url: string; description: string | null; events: string[]; enabled: boolean; created_at: string };
type Delivery = { id: string; endpoint_id: string; event_type: string; status: string; attempts: number; last_status_code: number | null; last_error: string | null; created_at: string; next_attempt_at: string };

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—");
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const isPast = (iso: string | null) => iso !== null && Date.parse(iso) < Date.now();
const deliveryTone = { succeeded: "good", failed: "bad", pending: "warn", sending: "info" } as const;

async function DevelopersContent({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();

  if (ws.role !== "owner") {
    return (
      <>
        <PageHeader title="Developers" subtitle="API keys, webhooks and the MCP server." />
        <div className="p-6">
          <Card>
            <EmptyState icon={<IconSettings />} title="Owners only" body="Ask a workspace owner to create an API key or webhook for you." />
          </Card>
        </div>
      </>
    );
  }

  const supabase = await createClient();
  const [{ data: keyRows }, { data: endpointRows }, { data: deliveryRows }] = await Promise.all([
    supabase.from("api_keys").select("id, name, prefix, scopes, created_at, last_used_at, expires_at, revoked_at").eq("workspace_id", ws.id).order("created_at", { ascending: false }),
    supabase.from("webhook_endpoints").select("id, url, description, events, enabled, created_at").eq("workspace_id", ws.id).order("created_at"),
    supabase
      .from("webhook_deliveries")
      .select("id, endpoint_id, event_type, status, attempts, last_status_code, last_error, created_at, next_attempt_at")
      .eq("workspace_id", ws.id)
      .order("created_at", { ascending: false })
      .limit(15),
  ]);
  const keys = (keyRows ?? []) as Key[];
  const endpoints = (endpointRows ?? []) as Endpoint[];
  const deliveries = (deliveryRows ?? []) as Delivery[];
  const endpointUrl = new Map(endpoints.map((e) => [e.id, e.url]));

  const h = await headers();
  const origin = `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
  const claudeCode = `claude mcp add --transport http climbos ${origin}/api/mcp \\\n  --header "Authorization: Bearer cos_YOUR_KEY"`;
  const mcpJson = JSON.stringify({ mcpServers: { climbos: { type: "http", url: `${origin}/api/mcp`, headers: { Authorization: "Bearer cos_YOUR_KEY" } } } }, null, 2);
  const curl = `curl ${origin}/api/v1/contacts?limit=5 \\\n  -H "Authorization: Bearer cos_YOUR_KEY"`;

  return (
    <>
      <PageHeader
        title="Developers"
        subtitle="Connect your own tools and AI assistants to this workspace."
        actions={
          <Link href="/docs/api" target="_blank" className="inline-flex items-center gap-1 text-[13px] text-fg-2 hover:text-fg">
            API reference <IconArrowUpRight className="size-3.5" />
          </Link>
        }
      />
      <div className="flex flex-col gap-8 p-6">
        <section className="grid items-start gap-6 lg:grid-cols-[1fr_340px]">
          <div className="flex flex-col gap-3">
            <div>
              <h2 className="text-[15px]">API keys</h2>
              <p className="text-[13px] text-fg-2">Each key may make {RATE_LIMIT_PER_MINUTE} requests a minute. Revoke a key as soon as you stop using it.</p>
            </div>
            <Card className="overflow-hidden">
              {keys.length === 0 ? (
                <EmptyState icon={<IconSettings />} title="No keys yet" body="Create a key to use the REST API or the MCP server." />
              ) : (
                <ul>
                  {keys.map((k) => {
                    const expired = isPast(k.expires_at);
                    const live = !k.revoked_at && !expired;
                    return (
                      <li key={k.id} className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3 last:border-0 hover:bg-hover">
                        <div className="min-w-0 flex-1">
                          <p className="flex items-center gap-2 truncate text-[13px] font-medium">
                            {k.name}
                            <span className="font-mono text-xs font-normal text-fg-3">{k.prefix}…</span>
                          </p>
                          <p className="text-xs text-fg-3">
                            Created {day(k.created_at)} · Last used {k.last_used_at ? day(k.last_used_at) : "never"}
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
                          <form action={revokeApiKey}>
                            <input type="hidden" name="slug" value={slug} />
                            <input type="hidden" name="id" value={k.id} />
                            <Button type="submit" size="sm" variant="danger">Revoke</Button>
                          </form>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}
            </Card>
          </div>
          <CreateKeyForm slug={slug} scopes={API_SCOPES.map((s) => ({ value: s, label: SCOPE_LABELS[s] }))} />
        </section>

        <section className="grid items-start gap-6 lg:grid-cols-[1fr_340px]">
          <div className="flex flex-col gap-3">
            <div>
              <h2 className="text-[15px]">Webhooks</h2>
              <p className="text-[13px] text-fg-2">
                Signed like Svix and Standard Webhooks, so any of their libraries can verify them. Failed deliveries are retried for about a day and a half.
              </p>
            </div>
            <Card className="overflow-hidden">
              {endpoints.length === 0 ? (
                <EmptyState icon={<IconSettings />} title="No endpoints yet" body="Add an https address to get contact.created and deal.stage_changed events." />
              ) : (
                <ul>
                  {endpoints.map((e) => (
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
                        <form action={setWebhookEndpointEnabled}>
                          <input type="hidden" name="slug" value={slug} />
                          <input type="hidden" name="id" value={e.id} />
                          <input type="hidden" name="enabled" value={e.enabled ? "false" : "true"} />
                          <Button type="submit" size="sm" variant="secondary">{e.enabled ? "Pause" : "Turn on"}</Button>
                        </form>
                        <form action={deleteWebhookEndpoint}>
                          <input type="hidden" name="slug" value={slug} />
                          <input type="hidden" name="id" value={e.id} />
                          <Button type="submit" size="sm" variant="danger">Delete</Button>
                        </form>
                      </div>
                      <EndpointTools slug={slug} id={e.id} />
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            {deliveries.length > 0 ? (
              <Card className="overflow-hidden">
                <p className="border-b border-line px-4 py-2 text-xs font-medium text-fg-3">Recent deliveries</p>
                <ul>
                  {deliveries.map((d) => (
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
          <CreateEndpointForm slug={slug} events={WEBHOOK_EVENTS.map((e) => ({ value: e, label: WEBHOOK_EVENT_LABELS[e] }))} />
        </section>

        <section className="flex flex-col gap-3">
          <div>
            <h2 className="text-[15px]">Use climbOS from Claude</h2>
            <p className="text-[13px] text-fg-2">
              The MCP server lets Claude and other assistants search contacts and companies, read metrics, the growth plan and experiments, add contacts and start lead searches. It can do only what the key&apos;s permissions allow.
            </p>
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card className="flex flex-col gap-2 p-4">
              <p className="text-[13px] font-medium">Claude Code</p>
              <Snippet label="Claude Code command" code={claudeCode} />
            </Card>
            <Card className="flex flex-col gap-2 p-4">
              <p className="text-[13px] font-medium">MCP config (.mcp.json and other clients)</p>
              <Snippet label="MCP configuration" code={mcpJson} />
            </Card>
          </div>
          <Card className="flex flex-col gap-2 p-4">
            <p className="text-[13px] font-medium">REST API</p>
            <p className="text-xs text-fg-3">
              Full reference at{" "}
              <Link href="/docs/api" target="_blank" className="text-fg underline underline-offset-2 hover:text-leaf">/docs/api</Link>
              {" "}(OpenAPI 3.1 at{" "}
              <Link href="/api/v1/openapi.json" target="_blank" className="text-fg underline underline-offset-2 hover:text-leaf">/api/v1/openapi.json</Link>).
            </p>
            <Snippet label="curl example" code={curl} />
          </Card>
        </section>
      </div>
    </>
  );
}
