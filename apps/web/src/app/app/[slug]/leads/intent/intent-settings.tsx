// The "Buying signals" section of Leads › Scoring: the settings form, what
// climbOS reads as your offer (the offerings and keywords check), and what it
// learned from your deals.

import { DEFAULT_STRENGTH, SIGNAL_KINDS, WATCHABLE_KINDS, cleanWeights, intentTerms, offeringsFrom, type SignalKind } from "@climbos/leads/intent";
import { Card, Pill, Section } from "@/components/ui";
import { formatDate } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { IntentSettingsForm, type IntentSettingsValues } from "./intent-settings-form";

type Learned = { weights?: unknown; deals?: number; won?: number; lost?: number; reason?: string; at?: string } | null;

export async function IntentSettingsSection({ slug, workspaceId, canEdit }: { slug: string; workspaceId: string; canEdit: boolean }) {
  const supabase = await createClient();
  const [{ data: s }, { data: profile }] = await Promise.all([
    supabase.from("intent_settings").select("weights, watch, keywords, ai_match, learned").eq("workspace_id", workspaceId).maybeSingle(),
    supabase.from("business_profiles").select("offerings").eq("workspace_id", workspaceId).maybeSingle(),
  ]);
  const manual = cleanWeights(s?.weights);
  const learned = s?.learned as Learned;
  const learnedWeights = cleanWeights(learned?.weights);
  const watch = (s?.watch ?? {}) as Record<string, unknown>;
  const weights = {} as Record<SignalKind, number>;
  const origin = {} as IntentSettingsValues["origin"];
  const watching = {} as Record<SignalKind, boolean>;
  for (const k of SIGNAL_KINDS) {
    const v = manual[k] ?? learnedWeights[k] ?? DEFAULT_STRENGTH[k];
    weights[k] = Math.round(v * 100);
    origin[k] = manual[k] !== undefined ? "yours" : learnedWeights[k] !== undefined ? "learned" : "default";
    watching[k] = WATCHABLE_KINDS.includes(k) ? watch[k] !== false : true;
  }
  const keywords = (s?.keywords as string[] | null) ?? [];
  const offerings = offeringsFrom(profile?.offerings as string | null);
  const terms = intentTerms({ offerings: profile?.offerings as string | null, keywords });
  const learnedOk = !!learned && Object.keys(learnedWeights).length > 0;

  return (
    <Section title="Buying signals" description="What shows a company is ready to buy, and how much each sign counts.">
      <div className="grid gap-4 lg:grid-cols-[1fr_300px]">
        <IntentSettingsForm slug={slug} canEdit={canEdit} values={{ weights, origin, watch: watching, keywords: keywords.join(", "), aiMatch: s?.ai_match ?? true }} />
        <div className="flex flex-col gap-4">
          <Card className="flex flex-col gap-2 p-4">
            <p className="text-xs font-medium text-fg-2">What climbOS looks for</p>
            {terms.length ? (
              <div className="flex flex-wrap gap-1">{terms.map((t) => <Pill key={t.phrase}>{t.phrase}</Pill>)}</div>
            ) : (
              <p className="text-xs text-fg-2">Nothing yet. Add your offerings to your business profile, or words above.</p>
            )}
            <p className="text-xs text-fg-2">
              {offerings.length ? `From your ${offerings.length} offering${offerings.length === 1 ? "" : "s"}` : "No offerings in your business profile"}
              {keywords.length ? ` and ${keywords.length} word${keywords.length === 1 ? "" : "s"} of your own` : ""}. Job posts that mention these, and AI&apos;s likely need, use them.
            </p>
          </Card>
          <Card className="flex flex-col gap-2 p-4">
            <p className="text-xs font-medium text-fg-2">Learned from your deals</p>
            {learnedOk ? (
              <p className="text-xs text-fg-2">
                From {learned?.deals} won and lost deals ({learned?.won} won), updated {learned?.at ? formatDate(learned.at) : "recently"}. Signals that came before your wins count more; ones that came before losses count less. Your own settings always win.
              </p>
            ) : (
              <p className="text-xs text-fg-2">{learned?.reason ?? "Once you have 20 won or lost deals, climbOS adjusts these weights to what worked for you."}</p>
            )}
          </Card>
        </div>
      </div>
    </Section>
  );
}
