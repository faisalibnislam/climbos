// The evidence behind a company's (or a person's) intent: the score and its
// reasons, the company's top open opportunity (which supersedes AI's "Likely
// need"; an older "Likely need" stays readable when there's no opportunity),
// and every signal with its date, one-line reason and a link to where it came from.

import type { HiringSummary } from "@climbos/leads";
import { CopyValue } from "@/components/ui/copy-value";
import Link from "next/link";
import { PROVIDER_LABEL, type AtsProvider } from "@climbos/leads";
import { markSignalsSeen } from "@/app/leads-enrich-actions";
import { Pill } from "@/components/ui";
import { formatDate } from "@/lib/format";
import { KIND_LABEL, formatReasons, isSignalKind, likelyNeed, parseReasons, sourceLabel } from "@/lib/intent";
import { IntentBadge } from "./intent-badge";

export type EvidenceSignal = {
  id: string;
  kind: string;
  title: string;
  reason: string | null;
  detail: Record<string, unknown> | null;
  strength: number | null;
  source: string | null;
  source_url: string | null;
  event_at: string | null;
  detected_at: string;
  seen_at: string | null;
  contact_id?: string | null;
};

/** The columns the panel reads, for the page's query. */
export const EVIDENCE_COLUMNS = "id, kind, title, reason, detail, strength, source, source_url, event_at, detected_at, seen_at, contact_id";

const KIND_TONE: Record<string, "good" | "info" | "warn" | "neutral"> = {
  funding: "good",
  leadership: "info",
  expansion: "good",
  budget: "good",
  hiring: "good",
  launch: "info",
  advertising: "info",
  tool_change: "info",
  engagement: "good",
  news: "neutral",
  website_change: "neutral",
  registry: "warn",
};

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);
const safeHref = (v: unknown) => (typeof v === "string" && /^https?:\/\//i.test(v) ? v : null);

export function EvidencePanel({
  slug,
  companyId,
  score,
  reasons,
  need,
  opportunity,
  signals,
  hiring,
  canEdit,
  title = "Buying intent",
}: {
  slug: string;
  companyId?: string;
  score: number | null;
  reasons: unknown;
  need?: unknown;
  /** The company's top open opportunity; when there is one, the old "Likely need" isn't shown. */
  opportunity?: { id: string; problem: string } | null;
  signals: EvidenceSignal[];
  hiring?: HiringSummary | null;
  canEdit: boolean;
  title?: string;
}) {
  const now = new Date();
  const why = formatReasons(parseReasons(reasons), now);
  const likely = opportunity ? null : likelyNeed(need);
  const cited = new Set(likely?.signal_ids ?? []);
  const unseen = signals.filter((s) => !s.seen_at).length;
  return (
    <section aria-label={title} className="overflow-hidden rounded-card border border-line bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="text-section-title">{title}</h2>
          {score !== null ? <IntentBadge score={score} /> : null}
          {unseen ? <span className="tnum text-meta text-sage">{unseen} new</span> : null}
        </div>
        {canEdit && unseen && companyId ? (
          <form action={markSignalsSeen}>
            <input type="hidden" name="slug" value={slug} />
            <input type="hidden" name="id" value={companyId} />
            <button type="submit" className="text-meta text-fg-2 hover:text-fg hover:underline">Mark all seen</button>
          </form>
        ) : null}
      </div>
      {why ? <p className="border-b border-line px-4 py-2.5 text-ui">{why}</p> : null}
      {opportunity ? (
        <div className="flex flex-col gap-0.5 border-b border-line bg-lime-soft px-4 py-2.5">
          <p className="text-ui">
            <span className="font-medium">Top opportunity: </span>
            <Link href={`/app/${slug}/leads/opportunities/${opportunity.id}`} className="hover:underline">
              {opportunity.problem}
            </Link>
          </p>
          <p className="text-meta text-fg-2">With the evidence, the offer that fits and who decides.</p>
        </div>
      ) : likely ? (
        <div className="flex flex-col gap-0.5 border-b border-line bg-lime-soft px-4 py-2.5">
          <p className="text-ui">
            <span className="font-medium">Likely need: {likely.offering}</span>, because {likely.because.replace(/^[A-Z]/, (ch) => ch.toLowerCase()).replace(/\.$/, "")}.
          </p>
          <p className="text-meta text-fg-2">An earlier AI suggestion from the signals marked below{likely.at ? `, ${formatDate(likely.at)}` : ""}. Opportunities replace it.</p>
        </div>
      ) : null}
      {hiring ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5 text-meta text-fg-2">
          <Pill tone={hiring.open_roles ? "good" : "neutral"}>{hiring.open_roles ? `${hiring.open_roles}${hiring.more ? "+" : ""} open roles` : "No open roles"}</Pill>
          {safeHref(hiring.board_url) ? (
            <CopyValue value={safeHref(hiring.board_url)!} label="job board link" open={safeHref(hiring.board_url)!}>
              <a href={safeHref(hiring.board_url)!} target="_blank" rel="noreferrer" className="hover:text-fg hover:underline">
                {PROVIDER_LABEL[hiring.provider as AtsProvider] ?? hiring.provider} job board
              </a>
            </CopyValue>
          ) : null}
          <span>checked {formatDate(hiring.checked_at)}</span>
          {hiring.departments.length ? <span className="truncate">· {hiring.departments.slice(0, 3).map((d) => `${d.name} (${d.count})`).join(", ")}</span> : null}
        </div>
      ) : null}
      {signals.length ? (
        <ul>
          {signals.map((s) => {
            const d = s.detail ?? {};
            const before = text(d.before);
            const after = text(d.after);
            const href = safeHref(s.source_url) ?? safeHref(d.url) ?? safeHref(d.board_url);
            const from = sourceLabel(s.source);
            const kind = isSignalKind(s.kind) ? KIND_LABEL[s.kind] : s.kind;
            const zero = s.strength === 0;
            return (
              <li key={s.id} className="flex flex-col gap-1 border-b border-line px-4 py-2.5 last:border-0">
                <div className="flex flex-wrap items-center gap-2 text-ui">
                  {!s.seen_at ? <span className="size-1.5 shrink-0 rounded-full bg-sage" aria-label="New" /> : null}
                  <Pill tone={zero ? "neutral" : (KIND_TONE[s.kind] ?? "neutral")}>{kind}</Pill>
                  <span className="min-w-0 flex-1">{s.reason ?? s.title}</span>
                  {cited.has(s.id) ? <Pill tone="good">Cited</Pill> : null}
                  <span className="tnum text-meta text-fg-2">{formatDate(s.event_at ?? s.detected_at)}</span>
                </div>
                <p className="flex flex-wrap items-center gap-x-2 text-meta text-fg-2">
                  {s.reason && s.title !== s.reason ? <span className="min-w-0 truncate">{s.title}</span> : null}
                  {href ? (
                    <CopyValue value={href} label="source link" open={href}>
                      <a href={href} target="_blank" rel="noreferrer" className="hover:text-fg hover:underline">
                        {from ? `Source: ${from}` : "Source"}
                      </a>
                    </CopyValue>
                  ) : from ? (
                    <span>Source: {from}</span>
                  ) : null}
                  {zero ? <span>Doesn&apos;t add to the score</span> : null}
                </p>
                {before || after ? (
                  <div className="grid gap-1 text-meta sm:grid-cols-2">
                    <p className="rounded-chip bg-red-soft px-2 py-1 text-fg-2"><span className="text-red">Before </span>{before ?? "–"}</p>
                    <p className="rounded-chip bg-lime-soft px-2 py-1 text-fg-2"><span className="text-sage">After </span>{after ?? "–"}</p>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="px-4 py-3 text-ui text-fg-2">No buying signals yet. climbOS checks companies on a deal or in a list every week.</p>
      )}
    </section>
  );
}
