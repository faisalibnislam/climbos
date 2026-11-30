// The weekly AI "Likely need" for a workspace's hottest companies (a step of
// intent_daily): for each hot company with fresh, strong signals and no answer
// since its newest signal, one intent_match AI run (1 credit, free on the
// workspace's own key) reads the evidence and the workspace's offerings and
// names the offering that fits, citing the signals (packages/runs/src/ai/intent-match.ts).
//
// At most intent_match_weekly_cap runs per workspace in any 7 days (platform
// setting, default 10), only when the workspace has offerings in its business
// profile and hasn't turned the feature off. Stops for the workspace when
// credits or the daily AI cap run out.

import { newsClassSignal } from "@climbos/leads";
import { offeringsFrom } from "@climbos/leads/intent";
import { runAiWith, type CreateModelOptions, type LanguageModel } from "@climbos/plan/ai";
import { matchIntent, type IntentEvidence, type LikelyNeed } from "@climbos/runs/ai";
import { workspaceAiPorts } from "../ai";
import type { Database } from "../db";
import type { JobContext } from "./context";

export const DEFAULT_WEEKLY_CAP = 10;

export type IntentMatchDeps = {
  db: Database;
  env?: NodeJS.ProcessEnv;
  createModel?: (o: CreateModelOptions) => LanguageModel;
  now?: () => Date;
};

const MESSAGES = {
  off: "AI isn't set up for this workspace.",
  unavailable: "AI isn't available right now.",
  notSaved: "The AI run couldn't be recorded.",
  failure: () => "The AI answer didn't pass climbOS's checks.",
};

/** Runs left this week for a workspace (the platform cap minus intent_match runs in the last 7 days). */
async function runsLeft(db: Database, ws: string): Promise<number> {
  return db.asService(async (q) => {
    const r = (
      await q.query<{ cap: number; used: number }>(
        `select coalesce((select (s.value #>> '{}')::int from public.platform_settings s where s.key = 'intent_match_weekly_cap' and jsonb_typeof(s.value) = 'number'), $2) as cap,
                (select count(*)::int from public.ai_runs a where a.workspace_id = $1 and a.feature = 'intent_match' and a.created_at > now() - interval '7 days') as used`,
        [ws, DEFAULT_WEEKLY_CAP],
      )
    ).rows[0];
    return Math.max(0, (r?.cap ?? DEFAULT_WEEKLY_CAP) - (r?.used ?? 0));
  });
}

export function makeIntentMatchStep(deps: IntentMatchDeps) {
  const now = deps.now ?? (() => new Date());
  return async (ws: string, ctx: JobContext): Promise<{ matched: number; none: number; failed: number }> => {
    const tally = { matched: 0, none: 0, failed: 0 };
    const setup = await deps.db.asService(async (q) => {
      const s = (
        await q.query<{ ai_match: boolean | null; offerings: string | null; actor: string | null }>(
          `select s.ai_match, b.offerings,
             (select m.user_id from public.workspace_members m where m.workspace_id = $1 and m.role in ('owner', 'editor') order by (m.role = 'owner') desc, m.created_at limit 1) as actor
           from (select 1) one
           left join public.intent_settings s on s.workspace_id = $1
           left join public.business_profiles b on b.workspace_id = $1`,
          [ws],
        )
      ).rows[0];
      return s;
    });
    const offerings = offeringsFrom(setup?.offerings);
    if (setup?.ai_match === false || !offerings.length || !setup?.actor) return tally;
    const left = await runsLeft(deps.db, ws);
    if (!left) return tally;
    const candidates = await deps.db.asService(async (q) =>
      (await q.query<{ company_id: string; name: string; category: string | null; city: string | null }>("select * from public.intent_match_candidates($1, $2)", [ws, left])).rows,
    );
    const ports = workspaceAiPorts({ db: deps.db, workspaceId: ws, actor: setup.actor, ...(deps.env ? { env: deps.env } : {}), ...(deps.createModel ? { createModel: deps.createModel } : {}) });
    for (const c of candidates) {
      const evidence = await deps.db.asService(async (q) =>
        (
          await q.query<IntentEvidence>(
            `select s.id::text as id, s.kind, left(coalesce(nullif(s.reason, '') || ': ', '') || s.title, 300) as text,
               to_char(coalesce(s.event_at, s.detected_at), 'YYYY-MM-DD') as date, s.source,
               (s.kind = 'news' and coalesce((s.detail ->> 'ambiguous')::boolean, false)) as ambiguous_news
             from public.company_signals s
             where s.company_id = $1 and s.workspace_id = $2 and coalesce(s.event_at, s.detected_at) > now() - interval '90 days'
               and coalesce(s.strength, public.intent_default_strength(s.kind)) > 0
             order by coalesce(s.strength, public.intent_default_strength(s.kind)) * public.intent_recency(coalesce(s.event_at, s.detected_at), now()) desc, s.detected_at desc
             limit 8`,
            [c.company_id, ws],
          )
        ).rows,
      );
      if (!evidence.length) continue;
      let creditsOut = false;
      const result = await runAiWith(
        {
          ...ports,
          start: async (run) => {
            const r = await ports.start(run);
            if ("error" in r && /credits|daily AI limit|paused/i.test(r.error)) creditsOut = true;
            return r;
          },
        },
        {
          feature: "intent_match",
          target: c.company_id,
          tier: "analysis",
          messages: MESSAGES,
          call: async (model) => {
            const r = await matchIntent({ company: { name: c.name, category: c.category, city: c.city }, offerings, evidence }, model);
            return r.ok ? { ok: true, output: { need: r.need, headlines: r.headlines }, usage: r.usage } : { ok: false, reason: r.reason, usage: r.usage, failure: r.failure };
          },
        },
      );
      if (!result.ok) {
        tally.failed += 1;
        if (creditsOut) break;
        continue;
      }
      const need: LikelyNeed | null = result.output.need;
      const stored = need ? { ...need, at: now().toISOString(), run_id: result.runId } : { none: true, at: now().toISOString(), run_id: result.runId };
      await deps.db.asService(async (q) => {
        // Ambiguous headlines the model classified become what they are about (detail keeps that AI said so).
        for (const h of result.output.headlines) {
          const x = newsClassSignal(h.kind);
          await q.query(
            `update public.company_signals set kind = $3, strength = $4, reason = $5,
               detail = detail || jsonb_build_object('ambiguous', false, 'classified_by', 'ai', 'class', $6::text)
             where id = $1 and company_id = $2 and kind = 'news' and coalesce((detail ->> 'ambiguous')::boolean, false)`,
            [h.id, c.company_id, x.kind, x.strength, x.reason, h.kind],
          );
        }
        await q.query("update public.companies set intent_need = $3::jsonb where id = $1 and workspace_id = $2", [c.company_id, ws, JSON.stringify(stored)]);
      });
      if (need) tally.matched += 1;
      else tally.none += 1;
    }
    if (candidates.length) ctx.log.info("intent match done", { workspace_id: ws, ...tally });
    return tally;
  };
}
