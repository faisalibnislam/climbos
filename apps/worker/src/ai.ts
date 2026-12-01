// AI on the worker, accounted exactly like the web app's runAi
// (apps/web/src/lib/ai.ts): the same runner (runAiWith in @climbos/plan/ai),
// the same key choice (the workspace's own key, else the newest active
// platform key, else the AI Gateway), the same caps and refund rules. Runs
// inside a playbook run are paid from its reserved credits
// (start_playbook_ai_run in 20261130180000_make_it_happen.sql).
// Keys are opened only when a run starts and never logged.

import { chainOrder, CLOUD_CHAIN_SETTING, createModel, parseCloudChain, runAiWith, type AiKeyChoice, type AiRunPorts, type CreateModelOptions, type LanguageModel, type ModelTier } from "@climbos/plan/ai";
import { draftEmail, draftJourneyEmail, writeCopy, writePageTitles, type DraftResult } from "@climbos/runs/ai";
import type { CopyInput, CopyOutcome, CopyService, DraftInput, DraftOutcome, DraftService, JourneyDraftInput, TitleInput, TitleOutcome } from "@climbos/runs";
import type { Database } from "./db";
import { outreachDraftCall, outreachFirstLineCall, outreachLabelCall, type OutreachCall } from "./outreach/calls";
import { open, parseKey } from "./secrets";

const OWN = ["ai_anthropic", "ai_openai", "ai_google"] as const;
const OWN_PROVIDER: Record<(typeof OWN)[number], "anthropic" | "openai" | "google"> = { ai_anthropic: "anthropic", ai_openai: "openai", ai_google: "google" };

export type WorkerAiOptions = {
  db: Database;
  env?: NodeJS.ProcessEnv;
  /** Tests inject a model; production builds one from the key. */
  createModel?: (o: CreateModelOptions) => LanguageModel;
  log?: (message: string, detail?: string) => void;
};

type Choice = AiKeyChoice & { sealed: string | null };

/** The key a run in this workspace would use (sealed), without opening it. */
export async function workerAiAccess(db: Database, workspaceId: string, env: NodeJS.ProcessEnv = process.env): Promise<Choice | null> {
  return db.asService(async (q) => {
    const own = (
      await q.query<{ provider: (typeof OWN)[number]; secret_ciphertext: string | null }>(
        "select provider, secret_ciphertext from public.connections where workspace_id = $1 and provider = any($2::text[]) and status = 'connected' order by (provider = 'ai_anthropic') desc limit 1",
        [workspaceId, OWN],
      )
    ).rows[0];
    if (own) return { kind: "own", provider: OWN_PROVIDER[own.provider], sealed: own.secret_ciphertext };
    const platform = (
      await q.query<{ provider: "anthropic" | "openai"; ciphertext: string }>(
        "select provider, ciphertext from public.platform_secrets where active and provider in ('anthropic', 'openai') order by (provider = 'anthropic') desc, coalesce(rotated_at, created_at) desc limit 1",
      )
    ).rows[0];
    if (platform) return { kind: "included", provider: platform.provider, sealed: platform.ciphertext };
    if (env.AI_GATEWAY_API_KEY?.trim()) return { kind: "included", provider: "gateway", sealed: null };
    return null;
  });
}


/**
 * The cloud providers a run in this workspace tries, in the team's chain order (Admin › Local AI models; Anthropic,
 * OpenAI, then Gemini by default), each switched on and holding a key: the workspace's own key for that provider,
 * else the platform's (Admin › API keys; Gemini's slot is google_ai). The AI Gateway, when set, comes last.
 */
export async function workerAiChain(db: Database, workspaceId: string, env: NodeJS.ProcessEnv = process.env): Promise<Choice[]> {
  return db.asService(async (q) => {
    const own = (
      await q.query<{ provider: (typeof OWN)[number]; secret_ciphertext: string | null }>(
        "select provider, secret_ciphertext from public.connections where workspace_id = $1 and provider = any($2::text[]) and status = 'connected'",
        [workspaceId, OWN],
      )
    ).rows;
    const platform = (
      await q.query<{ provider: string; ciphertext: string }>(
        "select distinct on (provider) provider, ciphertext from public.platform_secrets where active and provider in ('anthropic', 'openai', 'google_ai') order by provider, coalesce(rotated_at, created_at) desc",
      )
    ).rows;
    const setting = (await q.query<{ value: unknown }>("select value from public.platform_settings where key = $1", [CLOUD_CHAIN_SETTING])).rows[0]?.value;
    const out: Choice[] = [];
    for (const p of chainOrder(parseCloudChain(setting), () => true)) {
      const mine = own.find((o) => OWN_PROVIDER[o.provider] === p);
      if (mine) {
        out.push({ kind: "own", provider: p, sealed: mine.secret_ciphertext });
        continue;
      }
      const plat = platform.find((x) => x.provider === (p === "google" ? "google_ai" : p));
      if (plat) out.push({ kind: "included", provider: p, sealed: plat.ciphertext });
    }
    if (env.AI_GATEWAY_API_KEY?.trim()) out.push({ kind: "included", provider: "gateway", sealed: null });
    return out;
  });
}

/** access/chain/apiKey over the chain, for runAiWith's ports. */
function chainPorts(opts: WorkerAiOptions & { workspaceId: string }): Pick<AiRunPorts, "access" | "chain" | "apiKey" | "record" | "workspaceId"> {
  const env = opts.env ?? process.env;
  let choices: Choice[] = [];
  return {
    workspaceId: opts.workspaceId,
    access: async () => {
      choices = await workerAiChain(opts.db, opts.workspaceId, env);
      return choices[0] ? { kind: choices[0].kind, provider: choices[0].provider } : null;
    },
    chain: async () => {
      choices = await workerAiChain(opts.db, opts.workspaceId, env);
      return choices.map((c) => ({ kind: c.kind, provider: c.provider }));
    },
    apiKey: async (c) => {
      const choice = choices.find((x) => x.provider === c.provider && x.kind === c.kind);
      if (!choice) return null;
      if (choice.provider === "gateway") return env.AI_GATEWAY_API_KEY?.trim() || null;
      const raw = env.CONNECTIONS_KEY?.trim();
      if (!raw || !choice.sealed) return null;
      return open(choice.sealed, parseKey(raw));
    },
    // Every cloud attempt is logged; on the Mac the local port logs too (the hosted worker has the same table).
    record: async (e) => {
      try {
        await opts.db.asService((q) => q.query("select public.record_ai_route_event($1::jsonb)", [JSON.stringify(e)]));
      } catch {
        // The log never stops a run (older databases have no route log yet).
      }
    },
  };
}

const MESSAGES = {
  off: "AI isn't set up for this workspace, so the email was written from a template.",
  unavailable: "AI isn't available right now.",
  notSaved: "The AI run couldn't be recorded.",
  failure: () => "The AI draft didn't pass climbOS's checks.",
};

/** Ports for runAiWith inside one playbook run. */
export function playbookAiPorts(opts: WorkerAiOptions & { runId: string; workspaceId: string }): AiRunPorts {
  return {
    ...chainPorts(opts),
    start: async (run) => {
      try {
        const id = await opts.db.asService(async (q) =>
          (
            await q.query<{ id: string }>("select public.start_playbook_ai_run($1, $2, $3, $4, $5, $6) as id", [opts.runId, run.feature, run.target, run.provider, run.model, run.ownKey])
          ).rows[0]?.id,
        );
        return id ? { runId: id } : { error: "The AI run couldn't start." };
      } catch (e) {
        const hint = (e as { hint?: string }).hint;
        return { error: e instanceof Error ? e.message : "The AI run couldn't start.", ...(hint ? { hint } : {}) };
      }
    },
    finish: async (args) => {
      for (let i = 0; i < 2; i++) {
        try {
          return await opts.db.asService(async (q) =>
            Number(
              (
                await q.query<{ n: number }>("select public.finish_ai_run($1, $2, $3, $4, $5::jsonb, $6, $7) as n", [
                  args.run,
                  args.ok,
                  args.input_tokens_in,
                  args.output_tokens_in,
                  args.output_in === null ? null : JSON.stringify(args.output_in),
                  args.error_in,
                  args.failure_in,
                ])
              ).rows[0]?.n ?? 0,
            ),
          );
        } catch (e) {
          opts.log?.("finish_ai_run failed", e instanceof Error ? e.message : String(e));
        }
      }
      return null;
    },
    createModel: opts.createModel ?? createModel,
    ...(opts.log ? { log: opts.log } : {}),
  };
}

/** Drafts personal emails for a run: one AI run (one credit) per email, paid from the reservation. */
export function makeRunDrafter(opts: WorkerAiOptions & { runId: string; workspaceId: string; tier?: ModelTier }): DraftService {
  const ports = playbookAiPorts(opts);
  let creditsGone = false;
  /** One AI run (one playbook_draft credit) for one email; stops asking once the reservation is used up. */
  const once = async (target: string | null, call: (model: LanguageModel) => Promise<DraftResult>): Promise<DraftOutcome> => {
    if (creditsGone) return { ok: false, reason: "The credits reserved for this run are used up.", credits: true };
    let refusedForCredits = false;
    const result = await runAiWith(
      {
        ...ports,
        start: async (run) => {
          const r = await ports.start(run);
          if ("error" in r && /reserved for this run are used up|Not enough credits/i.test(r.error)) refusedForCredits = true;
          return r;
        },
      },
      {
        feature: "playbook_draft",
        target,
        tier: opts.tier ?? "analysis",
        messages: MESSAGES,
        call: async (model) => {
          const d = await call(model);
          return d.ok ? { ok: true, output: d.draft, usage: d.usage } : { ok: false, reason: d.reason, usage: d.usage, failure: d.failure };
        },
      },
    );
    if (result.ok) return { ok: true, draft: result.output };
    if (refusedForCredits) creditsGone = true;
    return { ok: false, reason: result.error, ...(refusedForCredits ? { credits: true } : {}) };
  };
  return {
    draft: (input: DraftInput) => once(input.recipient.company.companyId.slice(0, 200) || null, (model) => draftEmail(input, model)),
    journeyEmail: (input: JourneyDraftInput) => once(`journey:${input.kind}:${input.step.index + 1}`, (model) => draftJourneyEmail(input, model)),
  };
}

/** Writes page titles for a run: one AI run (one credit) per page, paid from the reservation. */
export function makeRunTitleWriter(opts: WorkerAiOptions & { runId: string; workspaceId: string; tier?: ModelTier }): (input: TitleInput) => Promise<TitleOutcome> {
  const ports = playbookAiPorts(opts);
  let creditsGone = false;
  return async (input) => {
    if (creditsGone) return { ok: false, reason: "The credits reserved for this run are used up.", credits: true };
    let refusedForCredits = false;
    const result = await runAiWith(
      {
        ...ports,
        start: async (run) => {
          const r = await ports.start(run);
          if ("error" in r && /reserved for this run are used up|Not enough credits/i.test(r.error)) refusedForCredits = true;
          return r;
        },
      },
      {
        feature: "playbook_titles",
        target: input.url.slice(0, 200),
        tier: opts.tier ?? "rewrite",
        messages: { ...MESSAGES, off: "AI isn't set up for this workspace, so the title was written from a plain pattern.", failure: () => "The AI title didn't pass climbOS's checks." },
        call: async (model) => {
          const r = await writePageTitles(input, model);
          return r.ok ? { ok: true, output: { title: r.title, description: r.description }, usage: r.usage } : { ok: false, reason: r.reason, usage: r.usage, failure: r.failure };
        },
      },
    );
    if (result.ok) return { ok: true, title: result.output.title, description: result.output.description };
    if (refusedForCredits) creditsGone = true;
    return { ok: false, reason: result.error, ...(refusedForCredits ? { credits: true } : {}) };
  };
}

/** Writes posts, story intros, review replies and offer headlines for a run: one AI run (one credit, playbook_draft) per piece, paid from the reservation. */
export function makeRunWriter(opts: WorkerAiOptions & { runId: string; workspaceId: string; tier?: ModelTier }): CopyService {
  const ports = playbookAiPorts(opts);
  let creditsGone = false;
  return {
    async write(input: CopyInput): Promise<CopyOutcome> {
      if (creditsGone) return { ok: false, reason: "The credits reserved for this run are used up.", credits: true };
      let refusedForCredits = false;
      const result = await runAiWith(
        {
          ...ports,
          start: async (run) => {
            const r = await ports.start(run);
            if ("error" in r && /reserved for this run are used up|Not enough credits/i.test(r.error)) refusedForCredits = true;
            return r;
          },
        },
        {
          feature: "playbook_draft",
          target: `${input.kind}:${input.topic}`.slice(0, 200),
          tier: opts.tier ?? "analysis",
          messages: { ...MESSAGES, off: "AI isn't set up for this workspace, so this was written from a template.", failure: () => "The AI copy didn't pass climbOS's checks." },
          call: async (model) => {
            const c = await writeCopy(input, model);
            return c.ok ? { ok: true, output: c.copy, usage: c.usage } : { ok: false, reason: c.reason, usage: c.usage, failure: c.failure };
          },
        },
      );
      if (result.ok) return { ok: true, copy: result.output };
      if (refusedForCredits) creditsGone = true;
      return { ok: false, reason: result.error, ...(refusedForCredits ? { credits: true } : {}) };
    },
  };
}

// ---------------------------------------------------------------------------
// Outreach: reply labels, drafted answers and first lines, outside any run.
// Charged to the workspace like any AI run (start_ai_run, one credit each,
// free on the workspace's own key), recorded against an owner or editor.
// ---------------------------------------------------------------------------

/** Ports for runAiWith for one workspace, outside a playbook run. */
export function workspaceAiPorts(opts: WorkerAiOptions & { workspaceId: string; actor: string }): AiRunPorts {
  const run = playbookAiPorts({ ...opts, runId: "" });
  return {
    ...run,
    ...chainPorts(opts),
    start: async (r) => {
      try {
        const id = await opts.db.asService(async (q) =>
          (await q.query<{ id: string }>("select public.start_ai_run($1, $2, $3, $4, $5, $6, $7) as id", [opts.workspaceId, opts.actor, r.feature, r.target, r.provider, r.model, r.ownKey])).rows[0]?.id,
        );
        return id ? { runId: id } : { error: "The AI run couldn't start." };
      } catch (e) {
        return { error: e instanceof Error ? e.message : "The AI run couldn't start." };
      }
    },
  };
}

const OUTREACH_MESSAGES = {
  off: "AI isn't set up for this workspace.",
  unavailable: "AI isn't available right now.",
  notSaved: "The AI run couldn't be recorded.",
  failure: () => "The AI answer didn't pass climbOS's checks.",
};

/** The outreach engine's AI (labels, drafted answers, first lines) through the shared runner. The calls themselves are in ./outreach/calls. */
export function makeOutreachAi(opts: WorkerAiOptions): import("./outreach/ai").OutreachAi {
  const run = async (workspaceId: string, actor: string, feature: string, tier: ModelTier, target: string, call: OutreachCall) => {
    const r = await runAiWith(workspaceAiPorts({ ...opts, workspaceId, actor }), { feature, target, tier, messages: OUTREACH_MESSAGES, call });
    return r.ok ? ({ ok: true, value: r.output } as const) : ({ ok: false, error: r.error } as const);
  };
  return {
    label: ({ workspaceId, actor, threadId, reply, labels }) => run(workspaceId, actor, "outreach_label", "rewrite", threadId, outreachLabelCall({ reply, labels })),
    draft: ({ workspaceId, actor, threadId, context }) => run(workspaceId, actor, "outreach_draft", "analysis", threadId, outreachDraftCall(context)),
    firstLine: ({ workspaceId, actor, itemId, facts }) => run(workspaceId, actor, "outreach_first_line", "rewrite", itemId, outreachFirstLineCall(facts)),
  };
}
