// Leads › Signals' other views (intelligence steps 2 and 4):
// - Mentions: public Reddit and LinkedIn posts (search results through Serper:
//   title, snippet, link and the date the search shows) where people ask for a
//   provider in your category or talk about leaving a competitor. Save or dismiss.
// - Alerts: every alert climbOS raised, newest first (the bell, Mac
//   notifications and the digest carry the same ones).

import Link from "next/link";
import { CopyValue } from "@/components/ui/copy-value";
import { ALERT_LEVEL_LABEL, ALERT_TYPE_LABEL, isAlertType, type AlertLevel } from "@climbos/leads/intel";
import { ContextOnlyMenu, DataTable, EmptyState, MenuLink, PageBody, Pill, SegmentedLinks, buttonClass, type Column } from "@/components/ui";
import { IconTarget } from "@/components/icons";
import { withParams, param, type SearchParams } from "@/lib/leads-filters";
import { createClient } from "@/lib/supabase/server";
import { INTEL_PAGE, day, pageLinks, pageOf } from "../intel/list-params";
import { PageNav } from "../intel/page-nav";
import { MentionRowMenu } from "./mention-row-menu";

// Intent (companies by buying intent) and Tenders were their own Leads tabs until the UX audit
// (owner decision 2026-12-02); they are views here now, and /leads/intent and /leads/tenders redirect.
export const SIGNAL_VIEWS = [
  { id: "signals", label: "Signals" },
  { id: "intent", label: "Intent" },
  { id: "tenders", label: "Tenders" },
  { id: "mentions", label: "Mentions" },
  { id: "alerts", label: "Alerts" },
] as const;
export type SignalView = (typeof SIGNAL_VIEWS)[number]["id"];
export const viewOf = (sp: SearchParams): SignalView => {
  const v = param(sp, "view");
  return SIGNAL_VIEWS.some((x) => x.id === v) ? (v as SignalView) : "signals";
};

/** The view switch at the top of Leads › Signals (scrolls sideways on a phone). */
export function ViewSwitch({ base, view }: { base: string; view: SignalView }) {
  return (
    <div className="max-w-full overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      <SegmentedLinks aria-label="Signals views" size="sm" className="w-max max-w-none!" items={SIGNAL_VIEWS.map((v) => ({ href: v.id === "signals" ? base : `${base}?view=${v.id}`, label: v.label, active: v.id === view }))} />
    </div>
  );
}

const n = (x: number) => x.toLocaleString("en-GB");

type Mention = { id: string; platform: "reddit" | "linkedin"; kind: "switching" | "looking"; topic: string; title: string; snippet: string; url: string; posted_at: string | null; status: string; found_at: string };

const MENTION_STATUSES = [
  { id: "open", label: "New and saved" },
  { id: "saved", label: "Saved" },
  { id: "dismissed", label: "Dismissed" },
] as const;

export async function MentionsView({ slug, workspaceId, sp, canEdit }: { slug: string; workspaceId: string; sp: SearchParams; canEdit: boolean }) {
  const base = `/app/${slug}/leads/signals`;
  const status = MENTION_STATUSES.some((s) => s.id === param(sp, "status")) ? param(sp, "status") : "open";
  const page = pageOf(sp);
  const supabase = await createClient();
  let q = supabase
    .from("market_mentions")
    .select("id, platform, kind, topic, title, snippet, url, posted_at, status, found_at", { count: "exact" })
    .eq("workspace_id", workspaceId)
    .order("found_at", { ascending: false })
    .range((page - 1) * INTEL_PAGE, page * INTEL_PAGE - 1);
  q = status === "open" ? q.in("status", ["new", "saved"]) : q.eq("status", status);
  const { data, count, error } = await q;
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as Mention[];
  const total = count ?? 0;
  const columns: Column<Mention>[] = [
    {
      key: "post",
      header: "Post",
      cell: (m) => (
        <span className="flex min-w-0 flex-col gap-0.5">
          <CopyValue value={m.url} label="post link" open={m.url}>
            <a href={m.url} target="_blank" rel="noreferrer" className="truncate text-ui font-medium text-fg hover:underline">
              {m.title}
            </a>
          </CopyValue>
          {m.snippet ? <span className="line-clamp-2 text-meta text-fg-2">{m.snippet}</span> : null}
        </span>
      ),
    },
    { key: "where", header: "Where", width: "w-24", cell: (m) => <Pill>{m.platform === "reddit" ? "Reddit" : "LinkedIn"}</Pill> },
    { key: "why", header: "Why it matters", priority: 2, cell: (m) => <span className="text-meta text-fg-2">{m.kind === "switching" ? `Talking about leaving ${m.topic}` : `Looking for ${m.topic}`}</span> },
    { key: "when", header: "Posted", width: "w-28", priority: 3, cell: (m) => <span className="text-meta text-fg-2 tnum">{m.posted_at ? day(m.posted_at) : `Found ${day(m.found_at)}`}</span> },
    { key: "status", header: "Status", width: "w-24", priority: 2, cell: (m) => (m.status === "saved" ? <Pill tone="good">Saved</Pill> : m.status === "dismissed" ? <Pill>Dismissed</Pill> : <Pill tone="info">New</Pill>) },
  ];
  return (
    <PageBody>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <ViewSwitch base={base} view="mentions" />
          <SegmentedLinks
            aria-label="Mention status"
            size="sm"
            items={MENTION_STATUSES.map((s) => ({ href: withParams(`${base}`, { view: "mentions" }, { status: s.id === "open" ? null : s.id }), label: s.label, active: s.id === status }))}
          />
        </div>
        <p className="text-meta text-fg-2">Public posts found through web search: the title, snippet and link only. Dates are what the search shows.</p>
        <DataTable
          caption="Reddit and LinkedIn mentions"
          columns={columns}
          rows={rows}
          rowKey={(m) => m.id}
          count={total ? `${n(total)} ${total === 1 ? "post" : "posts"}` : undefined}
          actions={canEdit ? (m) => <MentionRowMenu slug={slug} id={m.id} status={m.status} title={m.title} /> : undefined}
          empty={
            <EmptyState
              icon={<IconTarget />}
              title={status === "open" ? "No mentions yet" : "Nothing here"}
              body="Every day climbOS searches Reddit and LinkedIn for people asking for what you sell, or leaving your competitors, within each workspace's daily search cap."
            />
          }
          footer={rows.length ? <PageNav links={pageLinks(base, { ...sp, view: "mentions" }, page, total)} /> : null}
        />
      </div>
    </PageBody>
  );
}

type AlertRow = { id: string; type: string; level: string; title: string; body: string | null; page: string; created_at: string };
const LEVEL_TONE: Record<string, "good" | "warn" | "neutral" | "info"> = { very_high: "good", high: "info", medium: "neutral", low: "neutral" };

export async function AlertsView({ slug, workspaceId, sp }: { slug: string; workspaceId: string; sp: SearchParams }) {
  const base = `/app/${slug}/leads/signals`;
  const page = pageOf(sp);
  const supabase = await createClient();
  const { data, count, error } = await supabase
    .from("intel_alerts")
    .select("id, type, level, title, body, page, created_at", { count: "exact" })
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false })
    .range((page - 1) * INTEL_PAGE, page * INTEL_PAGE - 1);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as AlertRow[];
  const total = count ?? 0;
  const columns: Column<AlertRow>[] = [
    {
      key: "alert",
      header: "Alert",
      cell: (a) => (
        <span className="flex min-w-0 flex-col gap-0.5">
          <Link href={`/app/${slug}/${a.page}`} className="truncate text-ui font-medium text-fg hover:underline">
            {a.title}
          </Link>
          {a.body ? <span className="line-clamp-1 text-meta text-fg-2">{a.body}</span> : null}
        </span>
      ),
    },
    { key: "type", header: "Type", priority: 2, cell: (a) => <span className="text-meta text-fg-2">{isAlertType(a.type) ? ALERT_TYPE_LABEL[a.type] : a.type}</span> },
    { key: "level", header: "Strength", width: "w-28", cell: (a) => <Pill tone={LEVEL_TONE[a.level] ?? "neutral"}>{ALERT_LEVEL_LABEL[a.level as AlertLevel] ?? a.level}</Pill> },
    { key: "when", header: "When", width: "w-28", priority: 3, cell: (a) => <span className="text-meta text-fg-2 tnum">{day(a.created_at)}</span> },
  ];
  return (
    <PageBody>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <ViewSwitch base={base} view="alerts" />
          <Link href={`/app/${slug}/settings/notifications`} className={buttonClass("ghost", "sm")}>
            Where alerts reach you
          </Link>
        </div>
        <DataTable
          caption="Alerts"
          columns={columns}
          rows={rows}
          rowKey={(a) => a.id}
          // The Mac app's right-click on an alert: Open (the row's link).
          rowMenu={(a) => (
            <ContextOnlyMenu kind="row" label={`Actions for ${a.title}`}>
              <MenuLink href={`/app/${slug}/${a.page}`}>Open</MenuLink>
            </ContextOnlyMenu>
          )}
          count={total ? `${n(total)} ${total === 1 ? "alert" : "alerts"}` : undefined}
          empty={
            <EmptyState
              icon={<IconTarget />}
              title="No alerts yet"
              body="New funding, leadership changes, relevant job posts, tenders, intent rising to High and sharp score jumps on the companies you monitor show up here."
              action={
                <Link href={`/app/${slug}/leads/settings`} className={buttonClass("secondary")}>
                  Monitoring rules
                </Link>
              }
            />
          }
          footer={rows.length ? <PageNav links={pageLinks(base, { ...sp, view: "alerts" }, page, total)} /> : null}
        />
      </div>
    </PageBody>
  );
}
