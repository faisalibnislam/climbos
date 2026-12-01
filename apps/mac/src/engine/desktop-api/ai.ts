// AI for the desktop window (docs/stage4-conversion.md, "AI"). The window
// can't hold AI keys, so its actions send the input they gathered (with the
// signed-in person's own client) here, and the engine runs the feature with
// the workspace's key, exactly as the web app's runAi does on the server:
//
//   POST /__climbos/ai/run     { feature, workspaceId, target, input }
//        → 200 { ok: true, output, runId } | 200 { ok: false, error }
//          400 bad request, 401 not signed in, 403 can't edit the workspace
//   POST /__climbos/ai/status  { workspaceId }
//        → 200 { access, usedToday, cap, balance }   (lib/ai's aiStatus)
//
// Features and their input and output: apps/web/src/lib/ai-engine-features.ts.
// Key choice (the workspace's own key, else the newest active platform key,
// else the AI Gateway), credits, caps and refunds are the worker's ports
// (apps/worker/src/ai.ts) around runAiWith, the same runner the web uses.
// The caller's right to use AI is checked with their own session first;
// start_ai_run and finish_ai_run then run as the service role. Keys are
// opened only when a run starts and are never logged or returned.

import { workerAiAccess, workspaceAiPorts } from "../../../../worker/src/ai";
import type { Database } from "../../../../worker/src/db";
import { AI_FEATURES, OWN_KEY_PROVIDERS, pickOwnKey, type OwnKeyProvider } from "../../../../web/src/lib/ai-features";
import {
  AI_ENGINE_CALLS,
  isAiEngineFeature,
  messagesFor,
  runAiWith,
  startErrorMessage,
  type AiEngineStatus,
  type AiRunResponse,
  type CreateModelOptions,
  type LanguageModel,
} from "../../../../web/src/lib/ai-engine-features";
import type { Claims, LocalPg } from "../local-supabase/pg";

export type AiApiDeps = {
  pg: Pick<LocalPg, "as">;
  /** The worker's database interface over this computer's PGlite (asService for the run's records). */
  db: Database;
  /** The worker's environment: CONNECTIONS_KEY (the team's) opens sealed keys; AI_GATEWAY_API_KEY when set. */
  env: () => NodeJS.ProcessEnv;
  /** Tests inject a model; production builds one from the key. */
  createModel?: (o: CreateModelOptions) => LanguageModel;
  log?: (message: string, detail?: string) => void;
};

type Caller = { role: string; claims: Claims };
type Reply = { status: number; body: unknown };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The /__climbos/ai/ endpoints. Returns null for other paths. */
export async function aiApi(method: string, path: string, body: unknown, caller: Caller, deps: AiApiDeps): Promise<Reply | null> {
  if (path === "/__climbos/ai/run") return method === "POST" ? runFeature(body, caller, deps) : { status: 405, body: { message: "Use POST." } };
  if (path === "/__climbos/ai/status") return method === "POST" ? status(body, caller, deps) : { status: 405, body: { message: "Use POST." } };
  return null;
}

const asCaller = <T>(deps: AiApiDeps, caller: Caller, sql: string, params: unknown[]) =>
  deps.pg.as("authenticated", caller.claims, (tx) => tx.query<T>(sql, params)).then((r) => r.rows[0]);

async function runFeature(body: unknown, caller: Caller, deps: AiApiDeps): Promise<Reply> {
  const b = (body ?? {}) as { feature?: unknown; workspaceId?: unknown; target?: unknown; input?: unknown };
  if (!isAiEngineFeature(b.feature)) return { status: 400, body: { message: "That isn't an AI feature." } };
  if (typeof b.workspaceId !== "string" || !UUID.test(b.workspaceId)) return { status: 400, body: { message: "Workspace not found." } };
  if (b.target !== null && b.target !== undefined && typeof b.target !== "string") return { status: 400, body: { message: "The run's target must be text." } };
  if (!b.input || typeof b.input !== "object") return { status: 400, body: { message: "Nothing to run the AI on." } };
  const feature = b.feature;
  const workspaceId = b.workspaceId;
  const actor = caller.claims.sub;
  if (!actor) return { status: 401, body: { message: "Please sign in again." } };

  // May this person use AI here? Asked with their own session before the service role is used (as runAi does).
  const can = await asCaller<{ ok: boolean | null }>(deps, caller, "select public.can_edit_workspace($1) as ok", [workspaceId]).catch(() => null);
  if (can?.ok !== true) return { status: 403, body: { message: "Only owners and editors can use AI." } };

  const env = deps.env();
  const ports = workspaceAiPorts({ db: deps.db, env, workspaceId, actor, ...(deps.createModel ? { createModel: deps.createModel } : {}), ...(deps.log ? { log: deps.log } : {}) });
  const call = AI_ENGINE_CALLS[feature] as (input: unknown, model: LanguageModel) => ReturnType<(typeof AI_ENGINE_CALLS)[typeof feature]>;
  const result = await runAiWith<unknown>(
    {
      ...ports,
      // start_ai_run's refusals (daily cap, failed-run cap, credits) in the owner's words, as the web shows them.
      start: async (run) => {
        try {
          const id = await deps.db.asService(async (q) =>
            (
              await q.query<{ id: string }>("select public.start_ai_run($1, $2, $3, $4, $5, $6, $7) as id", [workspaceId, actor, run.feature, run.target, run.provider, run.model, run.ownKey])
            ).rows[0]?.id,
          );
          return id ? { runId: id } : { error: startErrorMessage(null) };
        } catch (e) {
          const err = e as { hint?: string | null; message?: string };
          if (!err.hint) deps.log?.("start_ai_run failed", err.message ?? String(e));
          return { error: startErrorMessage({ hint: err.hint ?? null, message: err.message ?? "" }) };
        }
      },
    },
    {
      feature,
      target: typeof b.target === "string" ? b.target.slice(0, 200) : null,
      tier: AI_FEATURES[feature].tier,
      call: (model) => call(b.input, model),
      messages: messagesFor(feature),
    },
  );
  const out: AiRunResponse = result.ok ? { ok: true, output: result.output as never, runId: result.runId } : { ok: false, error: result.error };
  return { status: 200, body: out };
}

async function status(body: unknown, caller: Caller, deps: AiApiDeps): Promise<Reply> {
  const workspaceId = (body as { workspaceId?: unknown } | undefined)?.workspaceId;
  if (typeof workspaceId !== "string" || !UUID.test(workspaceId)) return { status: 400, body: { message: "Workspace not found." } };
  const numbers = await asCaller<{ used: number | null; cap: number | null; balance: number | null }>(
    deps,
    caller,
    "select public.ai_used_today($1)::int as used, public.ai_daily_cap($1)::int as cap, public.credit_balance($1)::int as balance",
    [workspaceId],
  ).catch(() => null);
  if (!numbers) return { status: 403, body: { message: "Workspace not found." } };
  // The workspace's own key: the row the person can read (row-level security), labelled as lib/ai does.
  const owned = await deps.pg
    .as("authenticated", caller.claims, (tx) =>
      tx.query<{ id: string; provider: string; settings: { last4?: string } | null }>(
        "select id, provider, settings from public.connections where workspace_id = $1 and provider = any($2::text[]) and status = 'connected'",
        [workspaceId, Object.keys(OWN_KEY_PROVIDERS)],
      ),
    )
    .then((r) => r.rows);
  const own = pickOwnKey(owned);
  let access: AiEngineStatus["access"];
  if (own) {
    const p = OWN_KEY_PROVIDERS[own.provider as OwnKeyProvider];
    access = { kind: "own", provider: p.provider, connectionId: own.id, last4: own.settings?.last4 ?? null, label: p.label };
  } else {
    // Platform keys (Admin › API keys) are read with the service role: only which provider, never the key.
    const choice = await workerAiAccess(deps.db, workspaceId, deps.env());
    access = choice && choice.kind === "included" ? { kind: "included", provider: choice.provider as "anthropic" | "openai" | "gateway" } : { kind: "off" };
  }
  const out: AiEngineStatus = { access, usedToday: Number(numbers.used ?? 0), cap: Number(numbers.cap ?? 100), balance: Number(numbers.balance ?? 0) };
  return { status: 200, body: out };
}
