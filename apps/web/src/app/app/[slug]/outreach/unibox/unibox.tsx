"use client";

import { BUILT_IN_LABELS } from "@climbos/outreach";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { setThreadLabel, updateThread } from "@/app/outreach-inbox-actions";
import { IconInbox } from "@/components/icons";
import { Pill, Select, toast } from "@/components/ui";
import { buttonClass } from "@/components/ui/styles";
import { Conversation } from "./conversation";
import { LabelsSheet, ShortcutsSheet } from "./sheets";

export type Tone = "good" | "info" | "neutral" | "warn" | "bad";
export type Thread = {
  id: string;
  subject: string | null;
  counterpart: string | null;
  counterpart_name: string | null;
  snippet: string | null;
  label: string | null;
  label_source: "ai" | "rule" | "person" | null;
  unread: boolean;
  last_inbound_at: string | null;
  batch_id: string | null;
  mailbox_id: string;
  snoozed_until: string | null;
  remind_at: string | null;
  archived_at: string | null;
  draft_body: string | null;
  draft_source: "ai" | "person" | null;
  contact: { company: { name: string | null } | null } | null;
};
export type Message = {
  id: string;
  direction: "in" | "out";
  kind: "campaign" | "subsequence" | "reply" | "placement" | "auto_reply" | "bounce";
  status: "queued" | "sending" | "sent" | "unknown" | "failed" | "received";
  from_address: string | null;
  from_name: string | null;
  to_address: string | null;
  subject: string | null;
  body_text: string | null;
  snippet: string | null;
  error: string | null;
  created_at: string;
  sent_at: string | null;
  received_at: string | null;
};
export type Counts = { all: number; unread: number; snoozed: number; labels: Record<string, number>; campaigns: Record<string, number>; mailboxes: Record<string, number> };
export type LabelOption = { key: string; name: string; tone: Tone; custom?: boolean };

const BUILT_IN: LabelOption[] = BUILT_IN_LABELS.map((l) => ({ key: l.key, name: l.name, tone: l.tone }));

/** "Today, 12:03", "Yesterday", "30 Nov". */
export function when(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const now = new Date();
  const day = (x: Date) => x.toDateString();
  if (day(d) === day(now)) return `Today, ${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
  const y = new Date(now.getTime() - 86_400_000);
  if (day(d) === day(y)) return "Yesterday";
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) });
}

export function Unibox({
  slug,
  canEdit,
  canSend,
  threads,
  counts,
  customLabels,
  campaigns,
  mailboxes,
  filters,
  selected,
  messages,
  error,
}: {
  slug: string;
  canEdit: boolean;
  /** Owners and Admins send replies; Members save drafts for them. */
  canSend: boolean;
  threads: Thread[];
  counts: Counts;
  customLabels: { key: string; name: string; tone: Tone }[];
  campaigns: { id: string; name: string }[];
  mailboxes: { id: string; address: string; provider: string; status: string }[];
  filters: { label: string | null; campaign: string | null; mailbox: string | null };
  selected: Thread | null;
  messages: Message[];
  error: string | null;
}) {
  const router = useRouter();
  const path = usePathname();
  // Opening a conversation marks it read once; every move to another one reloads the list from the server.
  const marked = useRef<Set<string>>(new Set());
  const [shortcuts, setShortcuts] = useState(false);
  const [labelsOpen, setLabelsOpen] = useState(false);
  const labels = useMemo<LabelOption[]>(() => [...BUILT_IN, ...customLabels.map((c) => ({ ...c, custom: true }))], [customLabels]);
  const campaignName = useMemo(() => new Map(campaigns.map((c) => [c.id, c.name])), [campaigns]);

  const href = useCallback(
    (next: Partial<{ label: string | null; campaign: string | null; mailbox: string | null; thread: string | null }>) => {
      const p = new URLSearchParams();
      const v = { ...filters, thread: selected?.id ?? null, ...next };
      for (const [k, x] of Object.entries(v)) if (x) p.set(k, x);
      const q = p.toString();
      return q ? `${path}?${q}` : path;
    },
    [filters, selected, path],
  );

  // Opening a conversation marks it read.
  useEffect(() => {
    if (!selected || !selected.unread || !canEdit || marked.current.has(selected.id)) return;
    marked.current.add(selected.id);
    void updateThread(slug, selected.id, { unread: false }, { quiet: true });
  }, [selected, canEdit, slug]);

  // Keyboard: J/K move, E archives, 1–8 set labels, ? lists the keys. No animation.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey || (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.closest("[role=dialog],[role=menu],[role=listbox]")))) return;
      const i = selected ? threads.findIndex((x) => x.id === selected.id) : -1;
      if (e.key === "j" || e.key === "k") {
        const next = threads[e.key === "j" ? Math.min(threads.length - 1, i + 1) : Math.max(0, i === -1 ? 0 : i - 1)];
        if (next) {
          e.preventDefault();
          router.push(href({ thread: next.id }), { scroll: false });
        }
      } else if (e.key === "?") {
        e.preventDefault();
        setShortcuts(true);
      } else if (selected && canEdit && e.key === "e") {
        e.preventDefault();
        const next = threads[i + 1] ?? threads[i - 1] ?? null;
        void updateThread(slug, selected.id, { archived: true }).then((r) => {
          if ("error" in r) toast(r.error, { tone: "error" });
          else router.push(href({ thread: next?.id ?? null }), { scroll: false });
        });
      } else if (selected && canEdit && /^[1-8]$/.test(e.key)) {
        const l = BUILT_IN[Number(e.key) - 1];
        if (l) {
          e.preventDefault();
          void setThreadLabel(slug, selected.id, l.key).then((r) => toast("error" in r ? r.error : `Labelled ${l.name}`, { tone: "error" in r ? "error" : "success" }));
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [threads, selected, canEdit, slug, router, href]);

  const rail = (
    <Rail
      counts={counts}
      labels={labels}
      campaigns={campaigns}
      mailboxes={mailboxes}
      filters={filters}
      href={href}
      onManage={() => setLabelsOpen(true)}
      onShortcuts={() => setShortcuts(true)}
      canEdit={canEdit}
    />
  );
  const railSelect = (
    <Select
      aria-label="Show"
      size="sm"
      className="w-full"
      value={filters.label ?? "all"}
      onValueChange={(v) => router.push(href({ label: v === "all" ? null : v, thread: null }))}
      options={[
        { value: "all", label: `All (${counts.all})` },
        { value: "unread", label: `Unread (${counts.unread})` },
        ...labels.map((l) => ({ value: l.key, label: `${l.name} (${counts.labels[l.key] ?? 0})` })),
        { value: "snoozed", label: `Snoozed (${counts.snoozed})` },
        { value: "archived", label: "Archived" },
      ]}
    />
  );

  return (
    <div className="grid min-h-0 grid-cols-1 lg:h-[calc(100dvh-9.5rem)] lg:grid-cols-[minmax(300px,360px)_minmax(0,1fr)] xl:grid-cols-[220px_360px_minmax(0,1fr)]">
      <aside className="hidden min-h-0 overflow-y-auto border-r border-line xl:block">{rail}</aside>

      <section aria-label="Conversations" className={`min-h-0 flex-col border-r border-line lg:flex ${selected ? "hidden" : "flex"}`}>
        <div className="flex flex-col gap-2 border-b border-line p-3 xl:hidden">
          {railSelect}
          {filters.campaign || filters.mailbox ? (
            <Link href={href({ campaign: null, mailbox: null, thread: null })} className="text-xs text-sage underline underline-offset-2">
              Show every campaign and mailbox
            </Link>
          ) : null}
        </div>
        {error ? <p className="m-3 rounded-card bg-red-soft px-3 py-2 text-ui text-red">{error}</p> : null}
        {threads.length === 0 && !error ? (
          <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
            <span className="grid size-10 place-items-center rounded-control bg-surface-2 text-fg-3">
              <IconInbox width={20} height={20} />
            </span>
            <p className="text-title font-semibold">{filters.label || filters.campaign || filters.mailbox ? "Nothing here" : "No replies yet"}</p>
            <p className="max-w-[48ch] text-ui text-fg-2">
              {filters.label || filters.campaign || filters.mailbox ? "No conversations match this filter." : "Replies to your campaigns from every mailbox show here, sorted and labelled by climbOS."}
            </p>
            {/* Never a dead end: clear the filter, or go to where replies come from. */}
            {filters.label || filters.campaign || filters.mailbox ? (
              <Link href={href({ label: null, campaign: null, mailbox: null, thread: null })} className={buttonClass("secondary", "sm")}>
                Clear filters
              </Link>
            ) : (
              <Link href={`/app/${slug}/outreach/campaigns`} className={buttonClass("secondary", "sm")}>
                Open campaigns
              </Link>
            )}
          </div>
        ) : (
          <ul className="min-h-0 flex-1 divide-y divide-line overflow-y-auto">
            {threads.map((t) => (
              <ThreadRow key={t.id} t={t} active={t.id === selected?.id} unread={t.unread && t.id !== selected?.id} label={labels.find((l) => l.key === t.label) ?? null} campaign={t.batch_id ? (campaignName.get(t.batch_id) ?? null) : null} href={href({ thread: t.id })} />
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Conversation" className={`min-h-0 flex-col lg:flex ${selected ? "flex" : "hidden"}`}>
        {selected ? (
          <Conversation
            key={selected.id}
            slug={slug}
            canEdit={canEdit}
            canSend={canSend}
            thread={selected}
            messages={messages}
            labels={labels}
            campaign={selected.batch_id ? (campaignName.get(selected.batch_id) ?? null) : null}
            mailbox={mailboxes.find((m) => m.id === selected.mailbox_id) ?? null}
            backHref={href({ thread: null })}
          />
        ) : (
          <div className="hidden flex-1 items-center justify-center p-6 text-ui text-fg-2 lg:flex">Pick a conversation to read it. Press ? for keyboard shortcuts.</div>
        )}
      </section>

      <ShortcutsSheet open={shortcuts} onOpenChange={setShortcuts} labels={BUILT_IN} />
      {canEdit ? <LabelsSheet slug={slug} open={labelsOpen} onOpenChange={setLabelsOpen} labels={customLabels} /> : null}
    </div>
  );
}

function RailLink({ href, active, label, count, dot }: { href: string; active: boolean; label: string; count?: number; dot?: string }) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={`flex h-8 items-center gap-2 rounded-chip px-2 text-ui ${active ? "bg-hover font-medium text-fg" : "text-fg-2 hover:bg-hover hover:text-fg"}`}
    >
      {dot ? <span className={`size-1.5 shrink-0 rounded-full ${dot}`} aria-hidden /> : null}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count ? <span className="shrink-0 text-xs tabular-nums text-fg-3">{count}</span> : null}
    </Link>
  );
}

const DOT: Record<Tone, string> = { good: "bg-leaf", info: "bg-blue", neutral: "bg-fg-3", warn: "bg-amber", bad: "bg-red" };

function Rail({
  counts,
  labels,
  campaigns,
  mailboxes,
  filters,
  href,
  onManage,
  onShortcuts,
  canEdit,
}: {
  counts: Counts;
  labels: LabelOption[];
  campaigns: { id: string; name: string }[];
  mailboxes: { id: string; address: string }[];
  filters: { label: string | null; campaign: string | null; mailbox: string | null };
  href: (n: Partial<{ label: string | null; campaign: string | null; mailbox: string | null; thread: string | null }>) => string;
  onManage: () => void;
  onShortcuts: () => void;
  canEdit: boolean;
}) {
  const withReplies = campaigns.filter((c) => counts.campaigns[c.id]);
  return (
    <nav aria-label="Filters" className="flex flex-col gap-4 p-3">
      <div className="flex flex-col gap-0.5">
        <RailLink href={href({ label: null, thread: null })} active={!filters.label} label="All" count={counts.all} />
        <RailLink href={href({ label: "unread", thread: null })} active={filters.label === "unread"} label="Unread" count={counts.unread} />
      </div>
      <div className="flex flex-col gap-0.5">
        <p className="px-2 pb-1 text-caption font-medium text-fg-3">Labels</p>
        {labels.map((l) => (
          <RailLink key={l.key} href={href({ label: l.key, thread: null })} active={filters.label === l.key} label={l.name} count={counts.labels[l.key]} dot={DOT[l.tone]} />
        ))}
        {canEdit ? (
          <button type="button" onClick={onManage} className="mt-1 h-8 rounded-chip px-2 text-left text-ui text-sage hover:bg-hover">
            Manage labels
          </button>
        ) : null}
      </div>
      <div className="flex flex-col gap-0.5">
        <RailLink href={href({ label: "snoozed", thread: null })} active={filters.label === "snoozed"} label="Snoozed" count={counts.snoozed} />
        <RailLink href={href({ label: "archived", thread: null })} active={filters.label === "archived"} label="Archived" />
      </div>
      {withReplies.length ? (
        <div className="flex flex-col gap-0.5">
          <p className="px-2 pb-1 text-caption font-medium text-fg-3">Campaigns</p>
          {withReplies.map((c) => (
            <RailLink key={c.id} href={href({ campaign: filters.campaign === c.id ? null : c.id, thread: null })} active={filters.campaign === c.id} label={c.name} count={counts.campaigns[c.id]} />
          ))}
        </div>
      ) : null}
      {mailboxes.length > 1 ? (
        <div className="flex flex-col gap-0.5">
          <p className="px-2 pb-1 text-caption font-medium text-fg-3">Mailboxes</p>
          {mailboxes.map((m) => (
            <RailLink key={m.id} href={href({ mailbox: filters.mailbox === m.id ? null : m.id, thread: null })} active={filters.mailbox === m.id} label={m.address} count={counts.mailboxes[m.id]} />
          ))}
        </div>
      ) : null}
      <button type="button" onClick={onShortcuts} className="h-8 rounded-chip px-2 text-left text-xs text-fg-2 hover:bg-hover">
        Keyboard shortcuts (?)
      </button>
    </nav>
  );
}

function ThreadRow({ t, active, unread, label, campaign, href }: { t: Thread; active: boolean; unread: boolean; label: LabelOption | null; campaign: string | null; href: string }) {
  const name = t.counterpart_name || t.counterpart || "Unknown sender";
  const company = t.contact?.company?.name ?? null;
  return (
    <li>
      <Link href={href} scroll={false} aria-current={active ? "true" : undefined} className={`flex flex-col gap-1 px-4 py-3 ${active ? "bg-hover" : "hover:bg-hover"}`}>
        <div className="flex items-center gap-2">
          {unread ? <span className="size-2 shrink-0 rounded-full bg-leaf" aria-label="Unread" /> : null}
          <span className={`min-w-0 flex-1 truncate text-ui ${unread ? "font-semibold text-fg" : "font-medium text-fg"}`}>
            {name}
            {company ? <span className="font-normal text-fg-2">, {company}</span> : null}
          </span>
          <span className="shrink-0 text-xs text-fg-2" suppressHydrationWarning>{when(t.last_inbound_at)}</span>
        </div>
        <p className="truncate text-xs text-fg-2">{t.snippet || t.subject || "–"}</p>
        <div className="flex min-w-0 items-center gap-2">
          {label ? <Pill tone={label.tone}>{label.name}</Pill> : null}
          {t.snoozed_until && new Date(t.snoozed_until) > new Date() ? <Pill>Snoozed</Pill> : null}
          {campaign ? <span className="min-w-0 truncate text-xs text-fg-2">{campaign}</span> : null}
        </div>
      </Link>
    </li>
  );
}
