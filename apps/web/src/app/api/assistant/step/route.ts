// POST /api/assistant/step: one model step of the assistant on the website
// (the Mac app's window uses the engine's /__climbos/ai/assistant/* instead,
// lib/assistant/transport.ts). The window runs the loop and the tools; this
// runs the model with the workspace's key, accounted as assistant_chat by
// runAi (credits, the daily and failed-run caps, refunds), and streams
// newline-delimited JSON:
//   {"t":"text","text":"…"}*  then  {"t":"done","answer":StepAnswer}
import { type NextRequest } from "next/server";
import { ASSISTANT_OFF_MESSAGE, ASSISTANT_TIER, assistantCall, parseStepRequest, type StepAnswer } from "@climbos/plan/assistant";
import { AI_OFF_MESSAGE, runAi } from "@/lib/ai";
import { createClient } from "@/lib/supabase/server";

export const maxDuration = 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as { workspaceId?: unknown; request?: unknown } | null;
  const workspaceId = typeof body?.workspaceId === "string" && UUID.test(body.workspaceId) ? body.workspaceId : null;
  if (!workspaceId) return Response.json({ error: "Workspace not found." }, { status: 400 });
  const request = parseStepRequest(body?.request);
  if ("error" in request) return Response.json({ error: request.error }, { status: 400 });
  const supabase = await createClient();
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const line = (v: unknown) => controller.enqueue(enc.encode(`${JSON.stringify(v)}\n`));
      let answer: StepAnswer;
      try {
        const r = await runAi({
          supabase,
          workspaceId,
          feature: "assistant_chat",
          target: "assistant",
          tier: ASSISTANT_TIER,
          call: assistantCall(request, { onText: (text) => line({ t: "text", text }), abortSignal: req.signal }),
        });
        answer = r.ok ? { ok: true, result: r.output, runId: r.runId } : { ok: false, error: r.error === AI_OFF_MESSAGE ? ASSISTANT_OFF_MESSAGE : r.error };
      } catch {
        answer = { ok: false, error: "The assistant couldn't answer. Please try again." };
      }
      line({ t: "done", answer });
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "private, no-store" } });
}
