// The address for requests to Claude that don't come from a runner: the website's own calls and those of a test on a Mac. It keeps the rules of the runner's
// address (../host/gate.ts) without waking Fly for a question. The runner's stays for older Mac apps, and for requests that are too large here.
import { calls } from "../host/calls";
import { broke, charged, line, parse, payerOf, TOO_LARGE, wentWrong } from "../host/gate";
import { send } from "../host/send";
import { httpAction, type ActionCtx } from "./_generated/server";
import { MOST_ASKED } from "./sizes";

/** The body as text, or a refusal as soon as it is too large. It is let go of piece by piece: an action has 64 MB for everything. */
async function read(request: Request): Promise<string> {
  if (Number(request.headers.get("content-length") ?? 0) > MOST_ASKED) throw TOO_LARGE();
  if (!request.body) return "";
  const reader = request.body.getReader(), words = new TextDecoder();
  let text = "", size = 0;
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    const part = next.value as Uint8Array;
    if ((size += part.byteLength) > MOST_ASKED) { void reader.cancel().catch(() => {}); throw TOO_LARGE(); }
    text += words.decode(part, { stream: true });
  }
  return text + words.decode();
}
const plain = ({ status, error }: ReturnType<typeof wentWrong>) => new Response(JSON.stringify({ error }), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

async function answer(ctx: ActionCtx, request: Request): Promise<Response> {
  const { by, run } = payerOf((name) => request.headers.get(name)), asked = parse(await read(request), run !== null), gone = new AbortController(), bytes = new TextEncoder();
  // Whoever asked may leave. Then Claude is stopped, and only what it wrote until then is paid.
  const leave = () => gone.abort();
  if (request.signal?.aborted) leave(); else request.signal?.addEventListener("abort", leave, { once: true });
  // Nothing is answered before Claude's first word, so a refusal still has its own status.
  return await new Promise<Response>((begin) => {
    let out: ReadableStreamDefaultController<Uint8Array> | null = null;
    const say = (words: string) => {
      if (gone.signal.aborted) return;
      if (!out) begin(new Response(new ReadableStream<Uint8Array>({ start(c) { out = c; }, cancel: leave }), { headers: { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" } }));
      out!.enqueue(bytes.encode(words));
    };
    // The key is only for a computer of one's own, as in play.ts. Otherwise it comes with what was set aside.
    void send({ cloud: calls(ctx), key: process.env.ANTHROPIC_API_KEY, baseURL: process.env.ANTHROPIC_BASE_URL }, asked, by, run, gone.signal, (e) => say(line(e)))
      .then(({ charge }) => say(charged(charge)))
      .catch((e: unknown) => { if (gone.signal.aborted) return; const what = wentWrong(e); if (out) say(broke(what.error)); else begin(plain(what)); })
      // The action lives until its answer ends, so the books are done by now. An answer nobody waits for any more may be closed already.
      .finally(() => { if (!out) return begin(new Response(null, { status: 499 })); try { out.close(); } catch { /* It was. */ } });
  });
}

export const messages = httpAction(async (ctx, request): Promise<Response> => await answer(ctx, request).catch((e: unknown) => plain(wentWrong(e))));
