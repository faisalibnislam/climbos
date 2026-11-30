// The engine's one small AI interface: a label for a reply and a drafted
// answer. The production implementation (makeOutreachAi in ../ai.ts) runs
// through the shared, accounted runner (runAiWith); tests pass a fake.

import type { DraftContext } from "@climbos/outreach";

export type AiResult<T> = { ok: true; value: T } | { ok: false; error: string };

export interface OutreachAi {
  /** One label key for a reply (charged as one AI run). */
  label(input: { workspaceId: string; actor: string; threadId: string; reply: string; labels: { key: string; meaning: string }[] }): Promise<AiResult<string>>;
  /** A drafted answer the owner edits and sends (charged as one AI run). */
  draft(input: { workspaceId: string; actor: string; threadId: string; context: DraftContext }): Promise<AiResult<string>>;
  /** A personal first line for a campaign email. */
  firstLine?(input: { workspaceId: string; actor: string; itemId: string; facts: Record<string, string> }): Promise<AiResult<string>>;
}
