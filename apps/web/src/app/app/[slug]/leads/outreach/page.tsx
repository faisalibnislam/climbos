import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { Card, EmptyState, Pill } from "@/components/ui";
import { IconUsers } from "@/components/icons";
import { disconnectBridge } from "@/app/outreach-actions";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../page-header";
import { BATCH_STATUS } from "./status";
import { BridgeForm, CheckBridgeButton, NewBatchForm, OutreachSettingsForm } from "./outreach-forms";

export const metadata: Metadata = { title: "Outreach" };

export default function Outreach({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Content params={params} />
    </Suspense>
  );
}

type Health = { ok?: boolean; ready?: boolean; missing?: string[]; mailbox?: string | null; checked_at?: string };

const when = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC" : "never";

async function Content({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const [{ data: conn }, { data: settings }, { data: batches }, { data: lists }, { data: counts }] = await Promise.all([
    supabase.from("connections").select("id, account_label, status, last_error, last_synced_at, settings").eq("workspace_id", ws.id).eq("provider", "openoutreach").maybeSingle(),
    supabase.from("outreach_settings").select("daily_limit, paused, sender_name, postal_address").eq("workspace_id", ws.id).maybeSingle(),
    supabase.from("outreach_batches").select("id, name, status, created_at, last_error").eq("workspace_id", ws.id).order("created_at", { ascending: false }).limit(50),
    supabase.from("lead_lists").select("id, name, kind").eq("workspace_id", ws.id).order("name"),
    supabase.from("outreach_items").select("batch_id, status").eq("workspace_id", ws.id).limit(10000),
  ]);
  const health = ((conn?.settings as { health?: Health } | null)?.health ?? {}) as Health;
  const canEdit = ws.role !== "viewer";
  const isOwner = ws.role === "owner";

  const tally = new Map<string, { people: number; emailed: number; replied: number }>();
  for (const i of counts ?? []) {
    const t = tally.get(i.batch_id) ?? { people: 0, emailed: 0, replied: 0 };
    t.people += 1;
    if (i.status !== "queued" && i.status !== "pushed" && i.status !== "skipped") t.emailed += 1;
    if (i.status === "replied") t.replied += 1;
    tally.set(i.batch_id, t);
  }

  const connTone = !conn ? "neutral" : conn.status === "connected" && health.ready ? "good" : conn.status === "error" ? "bad" : "warn";
  const connLabel = !conn ? "Not connected" : conn.status === "connected" && health.ready ? "Ready to send" : conn.status === "error" ? "Can't reach it" : health.checked_at ? "Not ready" : "Not checked yet";

  return (
    <div className="grid gap-6 p-6 lg:grid-cols-[1fr_360px]">
      <div className="flex flex-col gap-4">
        <div>
          <h2 className="text-lg">Outreach</h2>
          <p className="max-w-2xl text-[13px] text-fg-2">
            Email business contacts from your own mailbox, through your private OpenOutreach copy. You write the emails; the workspace owner approves each batch before anything is sent; replies land in your inbox and stop the follow-ups. climbOS never signs in to LinkedIn or messages anyone there.
          </p>
        </div>

        {canEdit ? (
          <Card className="flex flex-col gap-3 p-4">
            <p className="text-[13px] font-medium">New batch</p>
            <NewBatchForm slug={slug} lists={lists ?? []} />
          </Card>
        ) : null}

        {!batches?.length ? (
          <EmptyState icon={<IconUsers />} title="No batches yet" body="Build one from a lead list. Nothing is sent until the owner approves it." />
        ) : (
          <Card className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-[13px]">
              <thead>
                <tr className="border-b border-line text-left text-xs text-fg-3">
                  <th className="px-4 py-2 font-medium">Batch</th>
                  <th className="px-4 py-2 font-medium">Status</th>
                  <th className="px-4 py-2 text-right font-medium">People</th>
                  <th className="px-4 py-2 text-right font-medium">Emailed</th>
                  <th className="px-4 py-2 text-right font-medium">Replied</th>
                </tr>
              </thead>
              <tbody>
                {batches.map((b) => {
                  const s = BATCH_STATUS[b.status as keyof typeof BATCH_STATUS] ?? BATCH_STATUS.draft;
                  const t = tally.get(b.id) ?? { people: 0, emailed: 0, replied: 0 };
                  return (
                    <tr key={b.id} className="border-b border-line last:border-0 hover:bg-hover">
                      <td className="px-4 py-2.5">
                        <Link href={`/app/${slug}/leads/outreach/${b.id}`} className="font-medium hover:underline">
                          {b.name}
                        </Link>
                        {b.last_error ? <p className="text-xs text-red">{b.last_error}</p> : null}
                      </td>
                      <td className="px-4 py-2.5">
                        <Pill tone={s.tone}>{s.label}</Pill>
                      </td>
                      <td className="tnum px-4 py-2.5 text-right">{t.people}</td>
                      <td className="tnum px-4 py-2.5 text-right">{t.emailed}</td>
                      <td className="tnum px-4 py-2.5 text-right">{t.replied}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card>
        )}
      </div>

      <div className="flex flex-col gap-4">
        <Card className="flex flex-col gap-3 p-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[13px] font-medium">Your OpenOutreach copy</p>
            <Pill tone={connTone}>{connLabel}</Pill>
          </div>
          {conn ? (
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
              <dt className="text-fg-3">App</dt>
              <dd className="truncate">{conn.account_label}</dd>
              <dt className="text-fg-3">Mailbox</dt>
              <dd className="truncate">{health.mailbox ?? "not connected yet"}</dd>
              <dt className="text-fg-3">Checked</dt>
              <dd>{when(health.checked_at)}</dd>
            </dl>
          ) : (
            <p className="text-xs text-fg-2">
              Deploy your private copy on Fly.io (see <span className="font-mono">infra/openoutreach/README.md</span>), with your mailbox&apos;s app password set there as a secret. climbOS never sees that password.
            </p>
          )}
          {conn?.last_error ? <p className="text-xs text-red">{conn.last_error}</p> : null}
          {conn && health.missing?.length ? <p className="text-xs text-fg-2">Set on the Fly app: {health.missing.join(", ")}</p> : null}
          {conn && canEdit ? <CheckBridgeButton slug={slug} /> : null}
          {isOwner ? (
            <details className="text-[13px]" open={!conn}>
              <summary className="cursor-pointer text-xs text-fg-2">{conn ? "Change connection" : "Connect"}</summary>
              <div className="mt-3 flex flex-col gap-3">
                <BridgeForm slug={slug} connected={!!conn} />
                {conn ? (
                  <form action={disconnectBridge}>
                    <input type="hidden" name="slug" value={slug} />
                    <button type="submit" className="text-xs text-red hover:underline">
                      Disconnect
                    </button>
                  </form>
                ) : null}
              </div>
            </details>
          ) : !conn ? (
            <p className="text-xs text-fg-3">The workspace owner connects it.</p>
          ) : null}
        </Card>

        <Card className="flex flex-col gap-3 p-4">
          <p className="text-[13px] font-medium">Settings</p>
          <OutreachSettingsForm
            slug={slug}
            isOwner={isOwner}
            values={{
              dailyLimit: settings?.daily_limit ?? 10,
              paused: !!settings?.paused,
              senderName: settings?.sender_name ?? "",
              postalAddress: settings?.postal_address ?? "",
            }}
          />
        </Card>
      </div>
    </div>
  );
}
