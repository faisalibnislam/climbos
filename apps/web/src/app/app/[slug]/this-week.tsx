import Link from "next/link";
import { buildBrief, type BriefFact } from "@climbos/plan/ai";
import type { BriefOutput } from "@/app/ai-actions";
import { IconArrowRight, IconSpark } from "@/components/icons";
import { EmptyState, Pill, Section, Tooltip } from "@/components/ui";
import { aiStatus, latestRun } from "@/lib/ai";
import { formatDateTime } from "@/lib/format";
import { loadBriefInput, MODULE_LABELS } from "@/lib/strategist";
import { createClient } from "@/lib/supabase/server";
import { AiButton } from "./ai-button";

const weekLabel = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/**
 * "This week" on the Overview (it replaces the Strategist page): the week's
 * next actions worked out from your own numbers, and a short written brief
 * when someone asks the AI for one. Each point cites its numbers.
 */
export async function ThisWeek({ slug, workspaceId, canEdit }: { slug: string; workspaceId: string; canEdit: boolean }) {
  const supabase = await createClient();
  const input = await loadBriefInput(supabase, workspaceId);
  const brief = buildBrief(input);
  const [ai, written] = await Promise.all([aiStatus(supabase, workspaceId), latestRun<BriefOutput>(supabase, workspaceId, "strategist_brief", brief.weekOf)]);
  const base = `/app/${slug}`;

  return (
    <Section
      id="this-week"
      title={`This week, from ${weekLabel(brief.weekOf)}`}
      description={written ? `Brief written ${formatDateTime(written.created_at)}. Every point comes from your numbers.` : "What changed and what to do next, worked out from your numbers."}
      actions={
        canEdit && brief.facts.length ? (
          <AiButton
            slug={slug}
            feature="strategist_brief"
            mode={ai.access.kind}
            label={written ? "Write it again" : "Write this week's brief"}
            pendingLabel="Writing…"
            variant="secondary"
          />
        ) : null
      }
    >
      {written ? (
        <ul className="flex flex-col gap-2.5 rounded-card border border-line bg-surface p-4">
          {written.output.points.map((p, i) => (
            <li key={i} className="flex flex-col gap-1">
              <p className="max-w-prose text-body">{p.text.replace(/\s*\[?\bF\d+\b\]?/g, "").trim()}</p>
              <span className="flex flex-wrap gap-1">
                {p.factIds.map((id) => (
                  <FactTag key={id} fact={written.output.brief.facts.find((f) => f.id === id)} />
                ))}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {brief.actions.length ? (
        <ul className="overflow-hidden rounded-card border border-line bg-surface">
          {brief.actions.map((a) => (
            <li key={a.key} className="border-b border-line last:border-0">
              <Link href={`${base}/${a.path}`} className="flex items-center gap-3 px-4 py-3 hover:bg-hover">
                <div className="min-w-0 flex-1">
                  <p className="text-ui font-medium">{a.title}</p>
                  <p className="text-meta text-fg-2">{a.why}</p>
                  {a.factIds.length ? (
                    <span className="mt-1 flex flex-wrap gap-1">
                      {a.factIds.map((id) => (
                        <FactTag key={id} fact={brief.facts.find((f) => f.id === id)} />
                      ))}
                    </span>
                  ) : null}
                </div>
                <Pill>{MODULE_LABELS[a.module]}</Pill>
                <IconArrowRight className="shrink-0 text-fg-3" />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <div className="rounded-card border border-line">
          <EmptyState
            kind="all-done"
            icon={<IconSpark />}
            title="Nothing needs you this week"
            body={brief.facts.length ? "Your plan, experiments and feedback have nothing waiting." : "Run an audit on the growth plan, or connect your website stats in Measure, and climbOS starts here."}
          />
        </div>
      )}
    </Section>
  );
}

function FactTag({ fact }: { fact?: BriefFact }) {
  return (
    <Tooltip content={fact?.detail}>
      <span className="inline-flex h-5 items-center rounded-chip border border-line bg-surface-2 px-1.5 text-meta text-fg-2">
        {fact ? `${fact.label}: ${fact.value}` : "A number from this week"}
      </span>
    </Tooltip>
  );
}
