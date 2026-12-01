// A list of signals with their evidence: category, what happened, when, the
// confidence badge (one click opens the source), topic, first and last seen,
// status, and (for the team) a menu to change the status.

import { Pill } from "@/components/ui";
import type { createClient } from "@/lib/supabase/server";
import { formatDate } from "@/lib/format";
import { CATEGORY_LABEL, SIGNAL_STATUS_LABEL, isCategory } from "@/lib/intel";
import { KIND_LABEL, isSignalKind, sourceLabel } from "@/lib/intent";
import { ConfidenceBadge } from "../../intel/badges";
import { SignalMenu } from "./signal-menu";

export type SignalRow = {
  id: string;
  kind: string;
  category: string | null;
  title: string;
  reason: string | null;
  detail: Record<string, unknown> | null;
  verification: string | null;
  status: string;
  source: string | null;
  source_url: string | null;
  topic_id: string | null;
  event_at: string | null;
  detected_at: string;
  first_seen_at: string | null;
  last_seen_at: string | null;
};

const safeHref = (v: unknown) => (typeof v === "string" && /^https?:\/\//i.test(v) ? v : null);

export function SignalList({ slug, signals, topics, canEdit, empty, showMenu = true }: { slug: string; signals: SignalRow[]; topics: Map<string, string>; canEdit: boolean; empty: string; showMenu?: boolean }) {
  if (!signals.length) return <p className="px-4 py-3 text-ui text-fg-2">{empty}</p>;
  return (
    <ul>
      {signals.map((s) => {
        const href = safeHref(s.source_url) ?? safeHref(s.detail?.url);
        const at = s.event_at ?? s.detected_at;
        const category = isCategory(s.category) ? CATEGORY_LABEL[s.category] : isSignalKind(s.kind) ? KIND_LABEL[s.kind] : s.kind;
        const from = sourceLabel(s.source);
        const topic = s.topic_id ? topics.get(s.topic_id) : undefined;
        const inactive = s.status !== "active";
        return (
          <li key={s.id} id={`signal-${s.id}`} className="flex scroll-mt-20 flex-col gap-1 border-t border-line px-4 py-2.5 outline-none first:border-t-0 target:bg-sage-soft">
            <div className="flex flex-wrap items-center gap-2 text-ui">
              <Pill>{category}</Pill>
              <span className={`min-w-0 flex-1 ${inactive ? "text-fg-2 line-through" : ""}`}>{s.reason ?? s.title}</span>
              <ConfidenceBadge verification={s.verification} at={at} href={href} />
              <span className="tnum text-meta text-fg-2">{formatDate(at)}</span>
              {canEdit && showMenu ? <SignalMenu slug={slug} id={s.id} status={s.status} /> : null}
            </div>
            <p className="flex flex-wrap items-center gap-x-2 text-meta text-fg-2">
              {s.reason && s.reason !== s.title ? <span className="min-w-0 truncate">{s.title}</span> : null}
              {from ? <span>Source: {from}</span> : null}
              {topic ? <span>Topic: {topic}</span> : null}
              {s.first_seen_at ? (
                <span className="tnum">
                  First seen {formatDate(s.first_seen_at)}
                  {s.last_seen_at && s.last_seen_at.slice(0, 10) !== s.first_seen_at.slice(0, 10) ? `, last seen ${formatDate(s.last_seen_at)}` : ""}
                </span>
              ) : null}
              {inactive ? <span>{SIGNAL_STATUS_LABEL[s.status as keyof typeof SIGNAL_STATUS_LABEL] ?? s.status}</span> : null}
            </p>
          </li>
        );
      })}
    </ul>
  );
}

/** Topic names for the ids given (built-in and the workspace's own). */
export async function topicNames(supabase: Awaited<ReturnType<typeof createClient>>, ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  const want = [...new Set(ids.filter((x): x is string => !!x))];
  if (!want.length) return new Map();
  const { data } = await supabase.from("intent_topics").select("id, name").in("id", want);
  return new Map(((data ?? []) as { id: string; name: string }[]).map((t) => [t.id, t.name]));
}
