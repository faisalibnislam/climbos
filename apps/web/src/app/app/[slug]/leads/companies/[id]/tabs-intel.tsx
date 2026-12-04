// The company page's intelligence tabs: Overview (the four scores and a
// summary), Intent, Signals and Opportunities. Every figure comes from stored
// records; where there's none, the tab says so.

import type { HiringSummary } from "@climbos/leads";
import Link from "next/link";
import { Pill, Section, buttonClass } from "@/components/ui";
import { Sparkline } from "@/components/charts";
import { formatDate } from "@/lib/format";
import { NOT_AVAILABLE, OPEN_STATUSES, parseExplanations, type Explanation } from "@/lib/intel";
import { must, mustRows } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { WhyLine } from "@/components/why-line";
import { whyForCompanies } from "@/lib/why-suggested";
import { EVIDENCE_COLUMNS, EvidencePanel, type EvidenceSignal } from "../../intent/evidence-panel";
import { WebsiteVisits } from "../../intent/website-activity";
import { StatusPill } from "../../intel/badges";
import { ScoreExplain } from "../../intel/score-explain";
import { CompanyLists } from "./company-actions";
import { SIGNAL_COLUMNS, tabHref, type TabProps } from "./company-shared";
import { ProfileCard } from "./profile-card";
import { SignalList, topicNames, type SignalRow } from "./signal-list";

export type ScoresRow = {
  fit: number | null;
  intent: number | null;
  signal: number | null;
  timing: number | null;
  opportunity: number | null;
  band: string | null;
  trend: string | null;
  confidence: number | null;
  topic_ids: string[] | null;
  explanation: unknown;
  computed_at: string;
};

type Reason = { factor: string; points: number; max: number; text: string };
type OppRow = { id: string; problem: string; score: number | null; status: string; last_updated_at: string; generated_by: string };

/** The stored fit reasons, for companies not scored by the intelligence engine yet. */
function FitFallback({ c, base }: { c: TabProps["c"]; base: string }) {
  const reasons = ((c.score_reasons as Reason[] | null) ?? []).slice().sort((a, b) => b.max - a.max);
  return (
    <Section
      title="Fit score"
      card
      actions={
        <Link href={`${base}/settings`} className="text-meta text-fg-2 hover:text-fg hover:underline">
          Change targets
        </Link>
      }
    >
      {c.fit_score !== null ? (
        <p className="flex items-baseline gap-1">
          <span className="figure text-figure">{c.fit_score}</span>
          <span className="text-meta text-fg-2">of 100</span>
        </p>
      ) : null}
      {reasons.length ? (
        <ul className="flex flex-col gap-1.5">
          {reasons.map((r) => (
            <li key={r.factor} className="flex items-start gap-2 text-meta">
              <span className={`tnum w-10 shrink-0 text-right ${r.points === r.max ? "text-sage" : "text-fg-2"}`}>
                {r.points}/{r.max}
              </span>
              <span className="text-fg-2">{r.text}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-meta text-fg-2">Enrich the company to score it against your targets.</p>
      )}
    </Section>
  );
}

function OpportunityList({ slug, rows, empty }: { slug: string; rows: OppRow[]; empty: string }) {
  if (!rows.length) return <p className="px-4 py-3 text-ui text-fg-2">{empty}</p>;
  return (
    <ul>
      {rows.map((o) => (
        <li key={o.id} className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-2.5 text-ui first:border-t-0">
          <Link href={`/app/${slug}/leads/opportunities/${o.id}`} className="min-w-0 flex-1 hover:underline">
            {o.problem}
          </Link>
          {o.generated_by === "ai" ? <Pill tone="warn">AI-explained</Pill> : null}
          <StatusPill status={o.status} />
          <span className="tnum w-12 text-right text-meta text-fg-2">{o.score ?? "–"}</span>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

export async function OverviewTab({ slug, workspaceId, c, canEdit, base, scores }: TabProps & { scores: ScoresRow | null }) {
  const supabase = await createClient();
  const [oppsRes, signalsRes, listsRes, memberRes, whys] = await Promise.all([
    supabase.from("opportunities").select("id, problem, score, status, last_updated_at, generated_by").eq("company_id", c.id).eq("workspace_id", workspaceId).in("status", [...OPEN_STATUSES]).order("score", { ascending: false, nullsFirst: false }).limit(3),
    supabase.from("company_signals").select(SIGNAL_COLUMNS).eq("company_id", c.id).eq("workspace_id", workspaceId).eq("status", "active").order("detected_at", { ascending: false }).limit(3),
    supabase.from("lead_lists").select("id, name").eq("workspace_id", workspaceId).eq("kind", "static").eq("entity", "companies").order("name"),
    supabase.from("lead_list_members").select("list_id").eq("workspace_id", workspaceId).eq("company_id", c.id),
    whyForCompanies(supabase, workspaceId, [c.id]),
  ]);
  const why = whys.get(c.id) ?? null;
  const opps = mustRows(oppsRes, "the company's opportunities") as unknown as OppRow[];
  const signals = mustRows(signalsRes, "the company's signals") as unknown as SignalRow[];
  const memberOf = new Set(mustRows(memberRes, "the company's lists").map((m) => m.list_id as string));
  const lists = mustRows(listsRes, "lists").map((l) => ({ id: l.id as string, name: l.name as string, member: memberOf.has(l.id as string) }));
  const topics = await topicNames(supabase, signals.map((s) => s.topic_id));
  const x = parseExplanations(scores?.explanation);
  return (
    <div className="grid gap-section lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="flex min-w-0 flex-col gap-section">
        {why ? (
          <Section title="Why suggested" card>
            <WhyLine text={why} className="whitespace-normal" />
          </Section>
        ) : null}
        {scores ? (
          <>
            <ScoreExplain part="opportunity" explanation={x.opportunity} />
            <div className="grid gap-3 sm:grid-cols-2">
              <ScoreExplain part="fit" explanation={x.fit} />
              <ScoreExplain part="intent" explanation={x.intent} />
              <ScoreExplain part="signal" explanation={x.signal} />
              <ScoreExplain part="timing" explanation={x.timing} />
            </div>
            <p className="text-meta text-fg-2">Scored {formatDate(scores.computed_at)}. Scores update when new evidence arrives.</p>
          </>
        ) : (
          <>
            <Section title="Intelligence scores" card>
              <p className="text-meta text-fg-2">Opportunity, intent, signal and timing: {NOT_AVAILABLE}. They appear after the next refresh.</p>
            </Section>
            <FitFallback c={c} base={base} />
          </>
        )}
      </div>
      <div className="flex min-w-0 flex-col gap-section">
        {c.profile ? (
          <Section
            title="Company profile"
            card
            actions={
              <Link href={tabHref(base, c.id, "data")} className="text-meta text-fg-2 hover:text-fg hover:underline">
                All
              </Link>
            }
          >
            <ProfileCard profile={c.profile} compact />
          </Section>
        ) : null}
        <Section
          title="Open opportunities"
          card
          flush
          actions={
            <Link href={tabHref(base, c.id, "opportunities")} className="text-meta text-fg-2 hover:text-fg hover:underline">
              All
            </Link>
          }
        >
          <OpportunityList slug={slug} rows={opps} empty={`Opportunities: ${NOT_AVAILABLE}`} />
        </Section>
        <Section
          title="Newest signals"
          card
          flush
          actions={
            <Link href={tabHref(base, c.id, "signals")} className="text-meta text-fg-2 hover:text-fg hover:underline">
              All
            </Link>
          }
        >
          <SignalList slug={slug} signals={signals} topics={topics} canEdit={canEdit} empty={`Signals: ${NOT_AVAILABLE}`} showMenu={false} />
        </Section>
        <Section title="Lists" card>
          <CompanyLists slug={slug} companyId={c.id} lists={lists} canEdit={canEdit} />
        </Section>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Intent
// ---------------------------------------------------------------------------

export async function IntentTab({ slug, workspaceId, c, canEdit, scores }: TabProps & { scores: ScoresRow | null }) {
  const supabase = await createClient();
  const [signalsRes, historyRes, topOppRes] = await Promise.all([
    supabase.from("company_signals").select(EVIDENCE_COLUMNS).eq("company_id", c.id).eq("workspace_id", workspaceId).eq("status", "active").order("detected_at", { ascending: false }).limit(30),
    supabase.from("company_score_history").select("day, intent").eq("company_id", c.id).eq("workspace_id", workspaceId).order("day", { ascending: true }).limit(120),
    supabase.from("opportunities").select("id, problem").eq("company_id", c.id).eq("workspace_id", workspaceId).in("status", [...OPEN_STATUSES]).order("score", { ascending: false, nullsFirst: false }).limit(1).maybeSingle(),
  ]);
  const signals = mustRows(signalsRes, "the company's signals") as EvidenceSignal[];
  const history = (mustRows(historyRes, "the score history") as { day: string; intent: number | null }[]).filter((h) => h.intent !== null);
  const topOpp = must(topOppRes, "the company's opportunities") as { id: string; problem: string } | null;
  const topics = await topicNames(supabase, scores?.topic_ids ?? []);
  const x = parseExplanations(scores?.explanation);
  const intent: Explanation | undefined = x.intent;
  return (
    <div className="grid gap-section lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="flex min-w-0 flex-col gap-section">
        <EvidencePanel
          slug={slug}
          companyId={c.id}
          score={c.intent_score}
          reasons={c.intent_reasons}
          need={c.intent_need}
          opportunity={topOpp ? { id: topOpp.id, problem: topOpp.problem } : null}
          signals={signals}
          hiring={(c.hiring as HiringSummary | null) ?? null}
          canEdit={canEdit}
        />
        <WebsiteVisits workspaceId={workspaceId} companyId={c.id} />
      </div>
      <div className="flex min-w-0 flex-col gap-section">
        <ScoreExplain part="intent" explanation={intent} />
        <Section title="Topics" card>
          {topics.size ? (
            <div className="flex flex-wrap gap-1.5">
              {[...topics.values()].map((t) => (
                <Pill key={t}>{t}</Pill>
              ))}
            </div>
          ) : (
            <p className="text-meta text-fg-2">{NOT_AVAILABLE}</p>
          )}
        </Section>
        <Section title="Intent over time" card>
          {history.length >= 2 ? (
            <>
              <Sparkline values={history.map((h) => h.intent ?? 0)} label={`Intent from ${formatDate(history[0]!.day)} to ${formatDate(history.at(-1)!.day)}`} className="h-12 w-full" />
              <p className="tnum text-meta text-fg-2">
                {history[0]!.intent} on {formatDate(history[0]!.day)}, {history.at(-1)!.intent} on {formatDate(history.at(-1)!.day)}
              </p>
            </>
          ) : history.length === 1 ? (
            <p className="tnum text-meta text-fg-2">
              {history[0]!.intent} on {formatDate(history[0]!.day)}. A trend shows after a second day.
            </p>
          ) : (
            <p className="text-meta text-fg-2">{NOT_AVAILABLE}</p>
          )}
        </Section>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Signals (every status, paginated)
// ---------------------------------------------------------------------------

export const SIGNALS_PAGE = 50;

export async function SignalsTab({ slug, workspaceId, c, canEdit, base, page }: TabProps & { page: number }) {
  const supabase = await createClient();
  const from = page * SIGNALS_PAGE;
  const res = await supabase
    .from("company_signals")
    .select(SIGNAL_COLUMNS, { count: "exact" })
    .eq("company_id", c.id)
    .eq("workspace_id", workspaceId)
    .order("detected_at", { ascending: false })
    .order("id", { ascending: true })
    .range(from, from + SIGNALS_PAGE - 1);
  const rows = mustRows(res, "the company's signals") as unknown as SignalRow[];
  const total = res.count ?? rows.length;
  const topics = await topicNames(supabase, rows.map((r) => r.topic_id));
  const pages = Math.max(1, Math.ceil(total / SIGNALS_PAGE));
  return (
    <Section
      card
      flush
      title={
        <>
          Signals <span className="tnum font-normal text-fg-2">{total.toLocaleString("en-GB")}</span>
        </>
      }
      description="Every signal, newest first, with its source and how sure climbOS is."
    >
      <div className="border-t border-line">
        <SignalList slug={slug} signals={rows} topics={topics} canEdit={canEdit} empty={`Signals: ${NOT_AVAILABLE}. climbOS checks companies on a deal or in a list every week.`} />
      </div>
      {pages > 1 ? (
        <div className="flex items-center justify-between gap-2 border-t border-line px-4 py-2.5">
          <span className="tnum text-meta text-fg-2">
            Page {page + 1} of {pages}
          </span>
          <span className="flex gap-2">
            {page > 0 ? (
              <Link href={tabHref(base, c.id, "signals", page > 1 ? `page=${page}` : "")} className={buttonClass("secondary", "sm")}>
                Newer
              </Link>
            ) : null}
            {page + 1 < pages ? (
              <Link href={tabHref(base, c.id, "signals", `page=${page + 2}`)} className={buttonClass("secondary", "sm")}>
                Older
              </Link>
            ) : null}
          </span>
        </div>
      ) : null}
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Opportunities
// ---------------------------------------------------------------------------

export async function OpportunitiesTab({ slug, workspaceId, c }: TabProps) {
  const supabase = await createClient();
  const rows = mustRows(
    await supabase.from("opportunities").select("id, problem, score, status, last_updated_at, generated_by").eq("company_id", c.id).eq("workspace_id", workspaceId).order("last_updated_at", { ascending: false }).limit(100),
    "the company's opportunities",
  ) as unknown as OppRow[];
  const open = rows.filter((r) => (OPEN_STATUSES as readonly string[]).includes(r.status));
  const closed = rows.filter((r) => !(OPEN_STATUSES as readonly string[]).includes(r.status));
  return (
    <div className="flex min-w-0 flex-col gap-section">
      <Section title="Open" description="Problems the evidence points to, matched to what you sell." card flush>
        <div className="border-t border-line">
          <OpportunityList slug={slug} rows={open} empty={`Open opportunities: ${NOT_AVAILABLE}`} />
        </div>
      </Section>
      {closed.length ? (
        <Section title="Closed" description="Dismissed, won and lost." card flush>
          <div className="border-t border-line">
            <OpportunityList slug={slug} rows={closed} empty="" />
          </div>
        </Section>
      ) : null}
    </div>
  );
}
