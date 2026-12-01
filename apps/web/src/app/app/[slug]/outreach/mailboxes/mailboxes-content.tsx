import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { timeZoneOptions } from "@/lib/business-profile";
import { workspaceBySlug } from "@/lib/workspaces";
import { MailboxesView, type MailboxRow, type ManagedOptions, type WarmupStats } from "./mailboxes-view";

// Outreach › Mailboxes, shared by the Next.js page and the desktop page. Only
// where the one-click Gmail and Outlook options come from differs: the server
// reads its own OAuth settings, the desktop app asks the engine.

export type MailboxOptions = { gmail: boolean; outlook: boolean };

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ mailbox?: string; open?: string }> };

const COLUMNS: string =
  "id, source, provider, address, sender_name, signature, daily_limit, min_gap_minutes, random_gap_minutes, send_days, send_start_minute, send_end_minute, time_zone, tags, status, status_reason, auto_paused, health_score, health, capabilities, warmup_enabled, warmup_started_at, warmup_slow, warmup_target, sync_error, last_synced_at, created_at";

export async function MailboxesContent({ params, searchParams, options }: Props & { options: MailboxOptions }) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const [boxes, overview, max, managed] = await Promise.all([
    supabase.from("outreach_mailboxes").select(COLUMNS).eq("workspace_id", ws.id).order("created_at"),
    supabase.rpc("outreach_overview", { ws: ws.id }),
    supabase.rpc("outreach_mailbox_daily_max"),
    // climbOS managed sending, offered beside the team's own mailboxes.
    supabase.rpc("outreach_managed_options", { ws: ws.id }),
  ]);
  // A failed read goes to the error page, never to an empty state.
  for (const r of [boxes, overview, max]) if (r && typeof r === "object" && "error" in r && (r as { error: unknown }).error) throw new Error("Couldn't load this page. Try again.");
  const rows = (boxes.data ?? []) as unknown as MailboxRow[];
  const sentToday = new Map<string, number>(
    (((overview.data as { mailboxes?: { id: string; sent_today: number }[] } | null)?.mailboxes) ?? []).map((m) => [m.id, Number(m.sent_today ?? 0)]),
  );
  // Each mailbox's warm-up numbers (its own only; the network stays private).
  const stats = await Promise.all(rows.map(async (m) => [m.id, ((await supabase.rpc("outreach_warmup_stats", { mailbox: m.id })).data ?? null) as WarmupStats | null] as const));
  return (
    <MailboxesView
      slug={ws.slug}
      role={ws.role}
      mailboxes={rows.map((m) => ({ ...m, sent_today: sentToday.get(m.id) ?? 0 }))}
      warmup={Object.fromEntries(stats)}
      dailyMax={Number(max.data ?? 50)}
      options={options}
      managed={(managed.data as ManagedOptions | null) ?? null}
      result={sp.mailbox ?? null}
      openId={sp.open ?? null}
      timeZones={timeZoneOptions().map((z) => ({ value: z.value, label: z.label, hint: z.offset, keywords: z.region }))}
      error={null}
    />
  );
}
