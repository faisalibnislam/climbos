// How the window reaches the model for one step, in each runtime, plus the
// history and audit ports. The window never holds AI keys:
// - the website streams from POST /api/assistant/step (newline-delimited JSON);
// - the Mac app starts a step in the engine and polls it for text
//   (/__climbos/ai/assistant/step, /poll, /cancel), since the engine's local
//   API answers whole bodies.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { StepAnswer, StepRequest } from "@climbos/plan/assistant";
import type { AuditPort, DisplayMessage, HistoryPort, StepTransport } from "./loop";

const UNREACHABLE = "The assistant couldn't be reached. Check your connection and try again.";

export const isDesktop = () => process.env.NEXT_PUBLIC_CLIMBOS_DESKTOP === "1";

/** The website: one streamed request per step. */
export function webTransport(fetchImpl: typeof fetch = fetch): StepTransport {
  return {
    async step(workspaceId: string, request: StepRequest, onText: (d: string) => void, signal?: AbortSignal): Promise<StepAnswer> {
      let res: Response;
      try {
        res = await fetchImpl("/api/assistant/step", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ workspaceId, request }), ...(signal ? { signal } : {}) });
      } catch {
        return { ok: false, error: signal?.aborted ? "Stopped." : UNREACHABLE };
      }
      if (!res.ok || !res.body) {
        const said = (await res.json().catch(() => null)) as { error?: string } | null;
        return { ok: false, error: said?.error ?? UNREACHABLE };
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      let answer: StepAnswer | null = null;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let nl: number;
          while ((nl = buf.indexOf("\n")) >= 0) {
            const raw = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (!raw) continue;
            const msg = JSON.parse(raw) as { t: "text"; text: string } | { t: "done"; answer: StepAnswer };
            if (msg.t === "text") onText(msg.text);
            else answer = msg.answer;
          }
        }
      } catch {
        return { ok: false, error: signal?.aborted ? "Stopped." : UNREACHABLE };
      }
      return answer ?? { ok: false, error: UNREACHABLE };
    },
  };
}

type Poll = { text: string; length: number; done: boolean; answer?: StepAnswer };

/** The Mac app: start in the engine, then poll until done (each poll waits up to 250 ms there for new text). */
export function engineTransport(api: <T>(path: `/__climbos/${string}`, body?: unknown) => Promise<T>): StepTransport {
  return {
    async step(workspaceId, request, onText, signal) {
      let stepId: string;
      try {
        const r = await api<{ stepId?: string; error?: string }>("/__climbos/ai/assistant/step", { workspaceId, request });
        if (!r.stepId) return { ok: false, error: r.error ?? UNREACHABLE };
        stepId = r.stepId;
      } catch (e) {
        const said = (e as { body?: { error?: unknown } }).body?.error;
        return { ok: false, error: typeof said === "string" ? said : e instanceof Error && e.message ? e.message : UNREACHABLE };
      }
      const stop = () => void api("/__climbos/ai/assistant/cancel", { stepId }).catch(() => undefined);
      signal?.addEventListener("abort", stop, { once: true });
      let from = 0;
      let misses = 0;
      try {
        for (;;) {
          let p: Poll;
          try {
            p = await api<Poll>("/__climbos/ai/assistant/poll", { stepId, from });
            misses = 0;
          } catch {
            // A hiccup on this computer's own server: try a few times before giving up.
            if (++misses > 5) return { ok: false, error: UNREACHABLE };
            await new Promise((r) => setTimeout(r, 300));
            continue;
          }
          if (p.text) onText(p.text);
          from = p.length;
          if (p.done) return p.answer ?? { ok: false, error: UNREACHABLE };
        }
      } finally {
        signal?.removeEventListener("abort", stop);
      }
    },
  };
}

// ---------------------------------------------------------------------------
// History: per person (row-level security), synced only as their own rows
// ---------------------------------------------------------------------------

export type ConversationRow = { id: string; title: string; cost_usd: number; updated_at: string; workspace_id: string | null };

/** Saves display messages as they settle. Streaming text is saved once, when it ends. Never throws. */
export function supabaseHistory(supabase: SupabaseClient, workspaceId: string | null): HistoryPort {
  const started = new Set<string>();
  return {
    async save(conversationId: string, m: DisplayMessage, meta: { costUsd: number; title: string }) {
      try {
        const now = new Date().toISOString();
        if (!started.has(conversationId)) {
          started.add(conversationId);
          await supabase.from("assistant_conversations").upsert({ id: conversationId, workspace_id: workspaceId, title: meta.title.slice(0, 200), cost_usd: meta.costUsd, updated_at: now }, { onConflict: "id" });
        } else {
          await supabase.from("assistant_conversations").update({ title: meta.title.slice(0, 200), cost_usd: Number(meta.costUsd.toFixed(6)), updated_at: now }).eq("id", conversationId);
        }
        const { id, kind, at, ...body } = m;
        await supabase.from("assistant_messages").upsert({ id: toUuid(id), conversation_id: conversationId, kind, body: { ...body, at }, created_at: at, updated_at: now }, { onConflict: "id" });
      } catch {
        // History is a convenience; the conversation goes on without it.
      }
    },
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Message ids are uuids already in the app; tests' short ids are made stable uuids. */
function toUuid(id: string): string {
  if (UUID.test(id)) return id;
  const hex = Array.from(id).reduce((h, c) => ((h * 31 + c.charCodeAt(0)) >>> 0), 7).toString(16).padStart(8, "0");
  return `${hex}-0000-4000-8000-${hex.padEnd(12, "0").slice(0, 12)}`;
}

/** The person's recent conversations (their own only: row-level security). */
export async function recentConversations(supabase: SupabaseClient, limit = 20): Promise<ConversationRow[]> {
  const { data } = await supabase.from("assistant_conversations").select("id, title, cost_usd, updated_at, workspace_id").order("updated_at", { ascending: false }).limit(limit);
  return ((data ?? []) as ConversationRow[]).map((r) => ({ ...r, cost_usd: Number(r.cost_usd) }));
}

/** One conversation's messages, oldest first. */
export async function loadConversation(supabase: SupabaseClient, conversationId: string): Promise<DisplayMessage[]> {
  const { data } = await supabase.from("assistant_messages").select("id, kind, body, created_at").eq("conversation_id", conversationId).order("created_at").limit(400);
  return ((data ?? []) as { id: string; kind: DisplayMessage["kind"]; body: Record<string, unknown>; created_at: string }[]).map((r) => ({ ...r.body, id: r.id, kind: r.kind, at: (r.body.at as string) ?? r.created_at }) as DisplayMessage);
}

/** Clears the person's own history everywhere it syncs. Returns how many conversations went. */
export async function clearHistory(supabase: SupabaseClient): Promise<number | null> {
  const { data, error } = await supabase.rpc("assistant_clear_history");
  return error ? null : Number(data ?? 0);
}

/** Each action to the audit log as the person, "via assistant". */
export function supabaseAudit(supabase: SupabaseClient, workspaceId: string): AuditPort {
  return async ({ tool, summary, detail }) => {
    const { error } = await supabase.rpc("assistant_record_action", { ws: workspaceId, tool, summary, detail });
    if (error) console.error("[assistant] audit line not written", error.message);
  };
}
