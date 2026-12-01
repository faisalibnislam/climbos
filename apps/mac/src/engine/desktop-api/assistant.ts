// The assistant's model steps for the desktop window (docs/assistant.md). The
// window runs the loop and the tools as the person; only the model call needs
// the AI keys, so it runs here, accounted like every AI feature (runAiWith:
// key choice, credits, the daily and failed-run caps, refunds), as feature
// assistant_chat on the cheapest tier. It goes through the router (runAiWith):
// assistant_chat isn't a local feature, so it always runs in the cloud, on the
// cheapest tier of each provider in the team's chain order (Anthropic, OpenAI,
// then Gemini by default), and every call is held to the team's cloud spending
// limits. When a limit stops a step, the panel says so and who can raise it.
//
// The local API answers whole JSON bodies (no streaming), so a step streams by
// polling: start it, then ask for the text so far until it's done. A poll
// waits up to 250 ms for new text, so the window sees words as they arrive
// with about four requests a second on this computer.
//
//   POST /__climbos/ai/assistant/step   { workspaceId, request } → { stepId } | { error }
//   POST /__climbos/ai/assistant/poll   { stepId, from }         → { text, length, done, answer? }
//   POST /__climbos/ai/assistant/cancel { stepId }               → { ok }
//
// Only the person who started a step can read or stop it. Finished steps are
// kept two minutes, then dropped. Keys never leave this process.

import type { Database } from "../../../../worker/src/db";
import { workspaceAiPorts } from "../../../../worker/src/ai";
import { messagesFor, runAiWith, startErrorMessage, type CreateModelOptions, type LanguageModel } from "../../../../web/src/lib/ai-engine-features";
import { ASSISTANT_OFF_MESSAGE, ASSISTANT_TIER, assistantCall, assistantLimitMessage, cloudBudget, parseStepRequest, watchedBudget, type CloudBudget, type StepAnswer, type StepResult } from "../../../../web/src/lib/assistant-engine";
import type { Claims, LocalPg } from "../local-supabase/pg";

export type AssistantApiDeps = {
  pg: Pick<LocalPg, "as">;
  db: Database;
  env: () => NodeJS.ProcessEnv;
  createModel?: (o: CreateModelOptions) => LanguageModel;
  log?: (message: string, detail?: string) => void;
  now?: () => number;
  /** The team's cloud spending limits; undefined uses the one the engine registered (setCloudBudget). */
  budget?: CloudBudget | null;
};

type Caller = { role: string; claims: Claims };
type Reply = { status: number; body: unknown };

type Step = { owner: string; text: string; done: boolean; answer: StepAnswer | null; endedAt: number | null; abort: AbortController; wake: (() => void)[] };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEEP_MS = 120_000;
const POLL_WAIT_MS = 250;
/** Steps one person may run at once (a window that loops can't start a hundred). */
const MAX_RUNNING_PER_PERSON = 2;

const steps = new Map<string, Step>();

const refuse = (status: number, text: string): Reply => ({ status, body: { error: text, message: text } });

function sweep(now: number) {
  for (const [id, s] of steps) if (s.endedAt !== null && now - s.endedAt > KEEP_MS) steps.delete(id);
}

/** The /__climbos/ai/assistant/ endpoints; null for other paths. */
export async function assistantApi(method: string, path: string, body: unknown, caller: Caller, deps: AssistantApiDeps): Promise<Reply | null> {
  if (!path.startsWith("/__climbos/ai/assistant/")) return null;
  if (method !== "POST") return refuse(405, "Use POST.");
  const who = caller.claims.sub;
  if (!who) return refuse(401, "Please sign in again.");
  const now = (deps.now ?? Date.now)();
  sweep(now);
  const b = (body ?? {}) as Record<string, unknown>;
  if (path === "/__climbos/ai/assistant/step") return start(b, who, caller, deps);
  if (path === "/__climbos/ai/assistant/poll") return poll(b, who);
  if (path === "/__climbos/ai/assistant/cancel") {
    const s = typeof b.stepId === "string" ? steps.get(b.stepId) : undefined;
    if (!s || s.owner !== who) return refuse(404, "That step has ended.");
    s.abort.abort();
    return { status: 200, body: { ok: true } };
  }
  return refuse(404, "Not found.");
}

async function start(b: Record<string, unknown>, who: string, caller: Caller, deps: AssistantApiDeps): Promise<Reply> {
  const workspaceId = b.workspaceId;
  if (typeof workspaceId !== "string" || !UUID.test(workspaceId)) return refuse(400, "Workspace not found.");
  const request = parseStepRequest(b.request);
  if ("error" in request) return refuse(400, request.error);
  const running = [...steps.values()].filter((s) => s.owner === who && !s.done).length;
  if (running >= MAX_RUNNING_PER_PERSON) return refuse(429, "The assistant is still answering. Wait for it, or press Stop.");
  // May this person use AI here? Asked with their own session before anything is charged (as /__climbos/ai/run).
  const can = await deps.pg
    .as("authenticated", caller.claims, (tx) => tx.query<{ ok: boolean | null }>("select public.can_edit_workspace($1) as ok", [workspaceId]))
    .then((r) => r.rows[0])
    .catch(() => null);
  if (can?.ok !== true) return refuse(403, "You aren't on this workspace's team.");

  const stepId = crypto.randomUUID();
  const step: Step = { owner: who, text: "", done: false, answer: null, endedAt: null, abort: new AbortController(), wake: [] };
  steps.set(stepId, step);
  const wake = () => {
    const w = step.wake.splice(0);
    for (const f of w) f();
  };
  const finish = (answer: StepAnswer) => {
    step.answer = answer;
    step.done = true;
    step.endedAt = (deps.now ?? Date.now)();
    wake();
  };

  const ports = workspaceAiPorts({ db: deps.db, env: deps.env(), workspaceId, actor: who, ...(deps.createModel ? { createModel: deps.createModel } : {}), ...(deps.log ? { log: deps.log } : {}) });
  const messages = { ...messagesFor("assistant_chat"), off: ASSISTANT_OFF_MESSAGE, noCloud: ASSISTANT_OFF_MESSAGE };
  const watch = watchedBudget(deps.budget === undefined ? cloudBudget() : deps.budget);
  void runAiWith<StepResult>(
    {
      ...ports,
      budget: watch.budget,
      // Never local: the chat is cheap cloud always (the heavy work goes to local models through tools).
      local: null,
      start: async (run) => {
        try {
          const id = await deps.db.asService(async (q) =>
            (await q.query<{ id: string }>("select public.start_ai_run($1, $2, $3, $4, $5, $6, $7) as id", [workspaceId, who, run.feature, run.target, run.provider, run.model, run.ownKey])).rows[0]?.id,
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
      feature: "assistant_chat",
      target: "assistant",
      tier: ASSISTANT_TIER,
      call: assistantCall(request, {
        onText: (d) => {
          step.text += d;
          wake();
        },
        abortSignal: step.abort.signal,
      }),
      messages,
    },
  )
    .then((r) => {
      const limit = watch.limit();
      finish(r.ok ? { ok: true, result: r.output, runId: r.runId } : { ok: false, error: step.abort.signal.aborted ? "Stopped." : limit ? assistantLimitMessage(limit) : r.error });
    })
    .catch((e: unknown) => {
      deps.log?.("assistant step failed", e instanceof Error ? e.message : String(e));
      finish({ ok: false, error: "The assistant couldn't answer. Please try again." });
    });
  return { status: 200, body: { stepId } };
}

async function poll(b: Record<string, unknown>, who: string): Promise<Reply> {
  const s = typeof b.stepId === "string" ? steps.get(b.stepId) : undefined;
  if (!s || s.owner !== who) return refuse(404, "That step has ended.");
  const from = typeof b.from === "number" && Number.isInteger(b.from) && b.from >= 0 ? b.from : 0;
  if (!s.done && s.text.length <= from) {
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, POLL_WAIT_MS);
      s.wake.push(() => {
        clearTimeout(t);
        resolve();
      });
    });
  }
  return { status: 200, body: { text: s.text.slice(from), length: s.text.length, done: s.done, ...(s.done ? { answer: s.answer } : {}) } };
}

/** For tests: forget every step. */
export function resetAssistantSteps(): void {
  steps.clear();
}
