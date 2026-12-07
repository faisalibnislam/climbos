"use client";

import { warmupProgress } from "@climbos/outreach";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";
import { updateMailbox, addManagedMailboxes } from "@/app/outreach-mailbox-actions";
import { IconMail } from "@/components/icons";
import { Button, ButtonLink, Card, EmptyState, Pill, Switch, Tooltip, toast, type ComboboxOption } from "@/components/ui";
import { MailboxSheet } from "./mailbox-sheet";

/** climbOS managed sending as the Mailboxes page offers it (outreach_managed_options). */
export type ManagedOptions = { enabled: boolean; free: number; free_per_day: number; in_use: number; can_use: boolean };

export type MailboxRow = {
  id: string;
  /** oauth: connected by the team; managed: one of climbOS's sending mailboxes. */
  source: "oauth" | "provider" | "managed";
  provider: "gmail" | "outlook";
  address: string;
  sender_name: string | null;
  signature: string | null;
  daily_limit: number;
  min_gap_minutes: number;
  random_gap_minutes: number;
  send_days: number[];
  send_start_minute: number;
  send_end_minute: number;
  time_zone: string | null;
  tags: string[];
  status: "active" | "paused" | "error" | "warming";
  status_reason: string | null;
  auto_paused: boolean;
  health_score: number | null;
  health: { band?: string; parts?: { key: string; label: string; points: number }[]; sent_7d?: number; bounces_7d?: number; complaints_7d?: number; blocklisted?: boolean };
  capabilities: string[];
  warmup_enabled: boolean;
  warmup_started_at: string | null;
  warmup_slow: boolean;
  warmup_target: number;
  sync_error: string | null;
  last_synced_at: string | null;
  created_at: string;
  sent_today: number;
};

export type WarmupStats = {
  available: boolean;
  enabled: boolean;
  started_at: string | null;
  slow: boolean;
  target: number;
  sent_14d: number;
  inbox_14d: number;
  spam_14d: number;
  saved_14d: number;
  replies_14d: number;
  received_14d: number;
  daily: { day: string; sent: number; inbox: number; spam: number }[];
  /** Since 20261228900000 (own-mailbox warm-up). */
  can_modify?: boolean;
  partners?: number;
  daily_max?: number;
  pair_daily_cap?: number;
  sent_today?: number;
};

const PROVIDER = { gmail: "Gmail", outlook: "Outlook" } as const;

/** What a mailbox is, in a few words: Gmail, Outlook, or climbOS managed sending. */
export function providerLabel(m: Pick<MailboxRow, "source" | "provider">) {
  return m.source === "managed" ? "climbOS managed sending" : PROVIDER[m.provider];
}

const RESULT: Record<string, { tone: "good" | "bad"; text: string }> = {
  "connected-gmail": { tone: "good", text: "Gmail connected. It joins the mailboxes your campaigns can send from." },
  "connected-outlook": { tone: "good", text: "Outlook connected. It joins the mailboxes your campaigns can send from." },
  cancelled: { tone: "bad", text: "You didn't finish signing in, so nothing was connected." },
  permission: { tone: "bad", text: "Only an Owner or Admin can connect mailboxes. Ask them to do it from this page." },
  "no-refresh": { tone: "bad", text: "The mailbox didn't let climbOS stay signed in. Try connecting it again." },
  "no-address": { tone: "bad", text: "We couldn't tell which address you signed in with. Try again with the mailbox you send from." },
  expired: { tone: "bad", text: "That sign-in took too long. Try connecting again." },
  failed: { tone: "bad", text: "Connecting didn't work. Try again in a minute." },
};

/** Everything the page needs to say about a mailbox's state, in plain words. */
export function mailboxState(m: Pick<MailboxRow, "status" | "provider" | "warmup_enabled" | "warmup_started_at" | "warmup_slow" | "auto_paused">) {
  if (m.status === "error") return { label: "Needs sign-in", tone: "bad" as const };
  if (m.status === "paused") return { label: m.auto_paused ? "Paused by climbOS" : "Paused", tone: m.auto_paused ? ("warn" as const) : ("neutral" as const) };
  if (m.status === "warming") return { label: "Warming up", tone: "info" as const };
  if (m.warmup_enabled && m.warmup_started_at && !warmupProgress(new Date(m.warmup_started_at), new Date(), m.warmup_slow).ready) return { label: "Sending, warming up", tone: "info" as const };
  return { label: "Sending", tone: "good" as const };
}

export function healthTone(score: number | null) {
  if (score === null) return { bar: "bg-fg-3", text: "text-fg-2" };
  if (score >= 80) return { bar: "bg-leaf", text: "text-sage" };
  if (score >= 50) return { bar: "bg-amber", text: "text-amber" };
  return { bar: "bg-red", text: "text-red" };
}

export function MailboxesView({
  slug,
  role,
  mailboxes,
  warmup,
  dailyMax,
  options,
  managed = null,
  result,
  openId,
  timeZones,
  error,
}: {
  slug: string;
  role: "owner" | "editor" | "viewer";
  mailboxes: MailboxRow[];
  warmup: Record<string, WarmupStats | null>;
  dailyMax: number;
  options: { gmail: boolean; outlook: boolean };
  managed?: ManagedOptions | null;
  result: string | null;
  openId: string | null;
  timeZones: ComboboxOption[];
  error: string | null;
}) {
  const router = useRouter();
  const path = usePathname();
  const [open, setOpen] = useState<string | null>(openId);
  // A failed connect stays as a banner (it needs action); a successful one is a toast.
  const [banner, setBanner] = useState<{ tone: "good" | "bad"; text: string } | null>(() => {
    const r = result ? (RESULT[result] ?? RESULT.failed!) : null;
    return r?.tone === "bad" ? r : null;
  });

  useEffect(() => {
    if (!result) return;
    const r = RESULT[result] ?? RESULT.failed!;
    if (r.tone === "good") toast(r.text, { tone: "success" });
    router.replace(path, { scroll: false });
  }, [result, router, path]);

  const sending = mailboxes.filter((m) => m.status === "active");
  const perDay = sending.reduce((s, m) => s + Math.min(m.daily_limit, dailyMax), 0);
  const selected = mailboxes.find((m) => m.id === open) ?? null;
  const canConnect = role === "owner";
  const connectLinks = (variant: "primary" | "secondary") => (
    <div className="flex flex-wrap gap-2">
      {options.gmail ? (
        <ButtonLink href={`/api/connections/mailbox/gmail/start?ws=${encodeURIComponent(slug)}`} variant={variant}>
          Connect Gmail
        </ButtonLink>
      ) : null}
      {options.outlook ? (
        <ButtonLink href={`/api/connections/mailbox/outlook/start?ws=${encodeURIComponent(slug)}`} variant={variant === "primary" && options.gmail ? "secondary" : variant}>
          Connect Outlook
        </ButtonLink>
      ) : null}
    </div>
  );

  return (
    <div className="flex min-w-0 flex-col gap-4 p-4 sm:p-6">
      {banner ? (
        <div role={banner.tone === "bad" ? "alert" : "status"} className={`flex items-start justify-between gap-3 rounded-card px-3 py-2.5 text-ui ${banner.tone === "bad" ? "bg-red-soft text-red" : "bg-lime-soft text-sage"}`}>
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)} className="shrink-0 text-xs font-medium underline underline-offset-2">
            Dismiss
          </button>
        </div>
      ) : null}
      {error ? <p className="rounded-card bg-red-soft px-3 py-2.5 text-ui text-red">{error}</p> : null}

      {mailboxes.length === 0 ? (
        <div className={`grid gap-4 ${managed?.enabled ? "md:grid-cols-2" : ""}`}>
          <Card className="p-0">
            <EmptyState
              icon={<IconMail width={20} height={20} />}
              title="Send from your own mailbox"
              body={
                options.gmail || options.outlook
                  ? canConnect
                    ? "Sign in with Google or Microsoft in one click. Campaigns go out from your own address, a few at a time, and replies come back to you."
                    : "Only an Owner or Admin can connect mailboxes. Ask them to open this page."
                  : "Connecting mailboxes isn't available yet. We're finishing this on our side."
              }
              action={canConnect ? connectLinks("primary") : undefined}
            />
          </Card>
          {managed?.enabled ? (
            <Card className="p-0">
              <EmptyState
                icon={<IconMail width={20} height={20} />}
                title="Or send from climbOS mailboxes"
                body={managedBody(managed, canConnect)}
                action={canConnect && managed.free > 0 ? <ManagedButton slug={slug} free={managed.free} variant="secondary" /> : undefined}
              />
            </Card>
          ) : null}
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Card className="flex min-w-0 flex-1 flex-col gap-0.5 px-4 py-3">
              <p className="text-ui font-medium text-fg">
                {sending.length === 0
                  ? "No mailbox is sending right now."
                  : `${sending.length} ${sending.length === 1 ? "mailbox sends" : "mailboxes rotate"}. About ${perDay.toLocaleString("en-GB")} emails a day in total.`}
              </p>
              <p className="text-xs text-fg-2">Each mailbox sends a few at a time with gaps between, inside its own hours.</p>
            </Card>
            {canConnect ? (
              <div className="flex flex-wrap gap-2">
                {connectLinks("secondary")}
                {managed?.enabled && managed.free > 0 ? <ManagedButton slug={slug} free={managed.free} variant="secondary" /> : null}
              </div>
            ) : (
              <p className="text-xs text-fg-2">Only an Owner or Admin can connect mailboxes.</p>
            )}
          </div>
          <MailboxTable mailboxes={mailboxes} slug={slug} role={role} onOpen={setOpen} />
        </>
      )}

      {selected ? (
        <MailboxSheet
          key={selected.id}
          slug={slug}
          role={role}
          mailbox={selected}
          warmup={warmup[selected.id] ?? null}
          dailyMax={dailyMax}
          timeZones={timeZones}
          open={Boolean(selected)}
          onOpenChange={(o) => !o && setOpen(null)}
        />
      ) : null}
    </div>
  );
}

function managedBody(m: ManagedOptions, canUse: boolean) {
  const base = "Mailboxes climbOS sets up and warms up on its own sending domains. They send only campaigns you approve, with your name and footer, and replies come to the Unibox.";
  if (m.free === 0) return `${base} None is free right now: an Admin adds more in Admin › Managed sending.`;
  if (!canUse) return `${base} Only an Owner or Admin can add them.`;
  return `${base} ${m.free === 1 ? "1 is" : `${m.free} are`} free, about ${m.free_per_day.toLocaleString("en-GB")} emails a day.`;
}

/** Adds one free climbOS mailbox to the workspace. */
function ManagedButton({ slug, free, variant }: { slug: string; free: number; variant: "primary" | "secondary" }) {
  const [pending, start] = useTransition();
  return (
    <Button
      variant={variant}
      disabled={pending || free < 1}
      onClick={() =>
        start(async () => {
          const r = await addManagedMailboxes(slug, 1);
          toast("error" in r ? r.error : (r.message ?? "Added"), { tone: "error" in r ? "error" : "success" });
        })
      }
    >
      {pending ? "Adding…" : "Add a climbOS mailbox"}
    </Button>
  );
}

function MailboxTable({ mailboxes, slug, role, onOpen }: { mailboxes: MailboxRow[]; slug: string; role: string; onOpen: (id: string) => void }) {
  const now = useMemo(() => new Date(), []);
  return (
    <div className="overflow-hidden rounded-card border border-line">
      <div className="flex items-center justify-between border-b border-line bg-surface-2 px-4 py-2 text-xs font-medium text-fg-2">
        <span>{mailboxes.length === 1 ? "1 mailbox" : `${mailboxes.length} mailboxes`}</span>
      </div>
      {/* Desktop table; stacked row cards below 768px. */}
      <table className="hidden w-full table-fixed text-ui md:table">
        <thead className="bg-surface-2 text-left text-xs font-medium text-fg-2">
          <tr className="border-b border-line">
            <th scope="col" className="w-[26%] px-4 py-2 font-medium">Mailbox</th>
            <th scope="col" className="w-[18%] px-4 py-2 font-medium">Status</th>
            <th scope="col" className="w-[11%] px-4 py-2 font-medium">Health</th>
            <th scope="col" className="w-[12%] px-4 py-2 text-right font-medium">Today</th>
            <th scope="col" className="hidden w-[10%] px-4 py-2 font-medium xl:table-cell">Warm-up</th>
            <th scope="col" className="hidden px-4 py-2 font-medium xl:table-cell">Last issue</th>
            <th scope="col" className="w-20 px-4 py-2 text-right font-medium">Sending</th>
          </tr>
        </thead>
        <tbody>
          {mailboxes.map((m) => (
            <tr key={m.id} className="cursor-pointer border-b border-line last:border-0 hover:bg-hover" onClick={() => onOpen(m.id)}>
              <td className="px-4 py-2.5">
                <MailboxCell m={m} onOpen={() => onOpen(m.id)} />
              </td>
              <td className="whitespace-nowrap px-4 py-2.5">
                <StatusCell m={m} slug={slug} canAllow={role === "owner"} />
              </td>
              <td className="px-4 py-2.5">
                <HealthCell score={m.health_score} />
              </td>
              <td className="whitespace-nowrap px-4 py-2.5 text-right">
                <UsageCell sent={m.sent_today} limit={m.daily_limit} />
              </td>
              <td className="hidden whitespace-nowrap px-4 py-2.5 text-fg-2 xl:table-cell">{warmupLabel(m, now)}</td>
              <td className="hidden truncate px-4 py-2.5 text-xs text-fg-2 xl:table-cell">{issue(m) ?? <span className="text-fg-3">–</span>}</td>
              <td className="px-4 py-2.5 text-right" onClick={(e) => e.stopPropagation()}>
                <PauseSwitch m={m} slug={slug} disabled={role === "viewer"} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="divide-y divide-line md:hidden">
        {mailboxes.map((m) => (
          <li key={m.id} className="flex flex-col gap-2 px-4 py-3">
            <div className="flex items-start justify-between gap-3">
              <MailboxCell m={m} onOpen={() => onOpen(m.id)} />
              <PauseSwitch m={m} slug={slug} disabled={role === "viewer"} />
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <StatusCell m={m} slug={slug} canAllow={role === "owner"} />
              <HealthCell score={m.health_score} />
              <UsageCell sent={m.sent_today} limit={m.daily_limit} />
            </div>
            {issue(m) ? <p className="truncate text-xs text-fg-2">{issue(m)}</p> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

function issue(m: MailboxRow): string | null {
  if (m.status === "error") return m.status_reason ?? `${PROVIDER[m.provider]} needs you to sign in again.`;
  if (m.source !== "managed" && !m.capabilities.includes("read")) return "Sign in again to see replies in the Unibox.";
  return m.status_reason ?? (m.sync_error ? "Couldn't check for replies just now. We'll try again." : null);
}

function warmupLabel(m: MailboxRow, now: Date) {
  if (!m.warmup_enabled || !m.warmup_started_at) return <span className="text-fg-3">–</span>;
  const p = warmupProgress(new Date(m.warmup_started_at), now, m.warmup_slow);
  return p.ready ? "Ready" : `Day ${p.day} of ${p.of}`;
}

function ProviderTile({ m }: { m: Pick<MailboxRow, "source" | "provider"> }) {
  return (
    <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-chip bg-surface-2 text-xs font-semibold text-fg-2">
      {m.source === "managed" ? "c" : m.provider === "gmail" ? "G" : "O"}
    </span>
  );
}

function MailboxCell({ m, onOpen }: { m: MailboxRow; onOpen: () => void }) {
  return (
    <button type="button" onClick={(e) => { e.stopPropagation(); onOpen(); }} className="flex w-full min-w-0 items-center gap-2.5 overflow-hidden text-left">
      <ProviderTile m={m} />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium text-fg">{m.address}</span>
        <span className="block truncate text-xs text-fg-2">
          {providerLabel(m)}
          {m.sender_name ? `, as ${m.sender_name}` : ""}
          {m.tags.length ? `, ${m.tags.join(", ")}` : ""}
        </span>
      </span>
    </button>
  );
}

function StatusCell({ m, slug, canAllow }: { m: MailboxRow; slug: string; canAllow: boolean }) {
  const s = mailboxState(m);
  return (
    <span className="flex items-center gap-2">
      <Pill tone={s.tone}>{s.label}</Pill>
      {m.status === "error" && m.source !== "managed" ? (
        <ButtonLink href={`/api/connections/mailbox/${m.provider}/start?ws=${encodeURIComponent(slug)}`} variant="secondary" size="sm">
          Sign in again
        </ButtonLink>
      ) : canAllow && m.status !== "error" && m.source !== "managed" && !m.capabilities.includes("calendar") ? (
        <ButtonLink href={`/api/connections/mailbox/${m.provider}/start?ws=${encodeURIComponent(slug)}`} variant="ghost" size="sm">
          Allow calendar
        </ButtonLink>
      ) : null}
    </span>
  );
}

export function HealthCell({ score }: { score: number | null }) {
  const t = healthTone(score);
  return (
    <span className="inline-flex items-center gap-2">
      <span className={`w-7 text-right text-ui font-semibold tabular-nums ${t.text}`}>{score ?? "–"}</span>
      <span className="h-1.5 w-12 overflow-hidden rounded-full bg-hover" aria-hidden>
        <span className={`block h-full rounded-full ${t.bar}`} style={{ width: `${score ?? 0}%` }} />
      </span>
      <span className="sr-only">Health {score ?? "not known yet"} out of 100</span>
    </span>
  );
}

function UsageCell({ sent, limit }: { sent: number; limit: number }) {
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <span className="tabular-nums text-fg">
        {sent} / {limit} <span className="text-xs text-fg-2">today</span>
      </span>
      <span className="h-1 w-16 overflow-hidden rounded-full bg-hover" aria-hidden>
        <span className="block h-full rounded-full bg-leaf" style={{ width: `${Math.min(100, (sent / Math.max(1, limit)) * 100)}%` }} />
      </span>
    </span>
  );
}

function PauseSwitch({ m, slug, disabled }: { m: MailboxRow; slug: string; disabled: boolean }) {
  const [pending, start] = useTransition();
  const [on, setOn] = useState(m.status === "active");
  const blocked = m.status === "error" || m.status === "warming";
  return (
    <Tooltip content={m.status === "error" ? "Sign in again first" : m.status === "warming" ? "Warming up only: campaigns don't send from it" : null}>
      <Switch
        aria-label={on ? `Pause ${m.address}` : `Resume ${m.address}`}
        checked={on}
        disabled={disabled || blocked || pending}
        onCheckedChange={(next) => {
          setOn(next);
          start(async () => {
            const r = await updateMailbox(slug, m.id, { status: next ? "active" : "paused" });
            if ("error" in r && r.error) {
              setOn(!next);
              toast(r.error, { tone: "error" });
            } else toast(next ? `${m.address} is sending again` : `${m.address} is paused`, { tone: "success" });
          });
        }}
      />
    </Tooltip>
  );
}
