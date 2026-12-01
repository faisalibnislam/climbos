// Leads › Scoring: the opportunity scoring section (weights, decay profiles,
// intent bands, AI explanations). Only the Owner and Admins can change it.

import { DEFAULT_BANDS, DEFAULT_DECAY, DEFAULT_SCORE_WEIGHTS, cleanBands, cleanProfiles, cleanScoreWeights } from "@climbos/leads/intel";
import { Section } from "@/components/ui";
import { createClient } from "@/lib/supabase/server";
import { ScoringSettingsForm } from "./scoring-settings-form";

export async function ScoringSettingsSection({ slug, workspaceId, canAdmin }: { slug: string; workspaceId: string; canAdmin: boolean }) {
  const supabase = await createClient();
  const { data: s } = await supabase.from("intent_settings").select("score_weights, decay_profiles, bands, opportunity_ai").eq("workspace_id", workspaceId).maybeSingle();
  const profiles = cleanProfiles(s?.decay_profiles);
  return (
    <Section
      title="Opportunity scoring"
      description={`Opportunity = ${DEFAULT_SCORE_WEIGHTS.fit}% fit + ${DEFAULT_SCORE_WEIGHTS.intent}% intent + ${DEFAULT_SCORE_WEIGHTS.signal}% signal + ${DEFAULT_SCORE_WEIGHTS.timing}% timing by default; change the mix and how fast evidence fades.`}
    >
      <ScoringSettingsForm
        slug={slug}
        canAdmin={canAdmin}
        values={{
          weights: cleanScoreWeights(s?.score_weights),
          profiles: { default: profiles.default ?? [...DEFAULT_DECAY], ...profiles },
          bands: s?.bands ? cleanBands(s.bands) : { ...DEFAULT_BANDS },
          opportunityAi: s?.opportunity_ai ?? true,
        }}
      />
    </Section>
  );
}
