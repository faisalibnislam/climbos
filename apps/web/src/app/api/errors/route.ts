// Passes the browser's error reports on to Sentry, scrubbed once more, so the page only ever talks to climbOS.
// Answers 204 and sends nothing until SENTRY_DSN is set. Only error events go on: no replays, attachments or sessions.
import { scrubEvent } from "@climbos/errors";

const MOST = 200 * 1024;
const nothing = () => new Response(null, { status: 204 });

/** The body, or null when it is larger than MOST. */
async function read(request: Request): Promise<Uint8Array | null> {
  if (Number(request.headers.get("content-length") ?? 0) > MOST) return null;
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const p of (request.body ?? new ReadableStream<Uint8Array>()) as unknown as AsyncIterable<Uint8Array>) {
    size += p.length;
    if (size > MOST) return null;
    parts.push(p);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.length; }
  return all;
}

type Item = { header: Record<string, unknown>; payload: Uint8Array };
/** An envelope: a header line, then items of a header line and a payload, which says its length or ends at a new line. */
function parse(bytes: Uint8Array): { header: Record<string, unknown>; items: Item[] } | null {
  const text = new TextDecoder();
  let at = 0;
  const line = () => {
    const end = bytes.indexOf(10, at), stop = end < 0 ? bytes.length : end, part = bytes.subarray(at, stop);
    at = stop + 1;
    return part;
  };
  try {
    const header = JSON.parse(text.decode(line())) as Record<string, unknown>, items: Item[] = [];
    while (at < bytes.length) {
      const head = text.decode(line()).trim();
      if (!head) continue;
      const h = JSON.parse(head) as Record<string, unknown>, length = typeof h.length === "number" ? h.length : null;
      let payload: Uint8Array;
      if (length === null) payload = line();
      else { payload = bytes.subarray(at, at + length); at += length + 1; }
      items.push({ header: h, payload });
    }
    return { header, items };
  } catch {
    return null;
  }
}

/** A DSN written one way only: lowercase host, no trailing slash. Null when it isn't one. */
function canonical(dsn: unknown): string | null {
  if (typeof dsn !== "string") return null;
  try {
    const u = new URL(dsn.trim());
    return u.username ? `${u.protocol}//${u.username}@${u.host}${u.pathname.replace(/\/+$/, "")}` : null;
  } catch {
    return null;
  }
}

/** Whether the report came from one of climbOS's own pages: the browser says so, or its origin is this site's. */
function ownPage(request: Request): boolean {
  if (request.headers.get("sec-fetch-site") === "same-origin") return true;
  const origin = request.headers.get("origin");
  if (!origin) return false;
  const own = [new URL(request.url).origin];
  try { if (process.env.SITE_URL) own.push(new URL(process.env.SITE_URL).origin); } catch { /* no site address set */ }
  return own.includes(origin);
}

/** Sentry's address for a project's envelopes, from its DSN. */
function ingest(dsn: string): { url: string; key: string } | null {
  try {
    const u = new URL(dsn), path = u.pathname.split("/").filter(Boolean), project = path.pop();
    if (!u.username || !project) return null;
    return { url: `${u.protocol}//${u.host}${path.length ? `/${path.join("/")}` : ""}/api/${project}/envelope/`, key: u.username };
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  const own = process.env.SENTRY_DSN?.trim();
  if (!own) return nothing();
  if (!ownPage(request)) return new Response(null, { status: 403 });
  const bytes = await read(request);
  if (!bytes) return new Response(null, { status: 413 });
  const envelope = parse(bytes);
  if (!envelope) return new Response(null, { status: 400 });
  const allowed = [canonical(own), canonical(process.env.NEXT_PUBLIC_SENTRY_DSN)].filter(Boolean);
  const dsn = canonical(envelope.header.dsn), to = dsn && allowed.includes(dsn) ? ingest(dsn) : null;
  if (!to) return nothing();
  const lines: string[] = [];
  for (const { header, payload } of envelope.items) {
    if (header.type !== "event") continue;
    try {
      lines.push(JSON.stringify({ type: "event" }), JSON.stringify(scrubEvent(JSON.parse(new TextDecoder().decode(payload)) as object)));
    } catch { /* an event that can't be read isn't sent */ }
  }
  if (!lines.length) return nothing();
  const { sent_at, event_id, sdk } = envelope.header;
  // The key goes in the auth header, so the envelope itself carries no DSN.
  const body = [JSON.stringify({ sent_at, event_id, sdk }), ...lines].join("\n");
  try {
    await fetch(to.url, {
      method: "POST", body, signal: AbortSignal.timeout(5000),
      headers: { "content-type": "application/x-sentry-envelope", "x-sentry-auth": `Sentry sentry_version=7, sentry_key=${to.key}, sentry_client=climbos-tunnel/1` },
    });
  } catch (e) {
    console.error("errors", e instanceof Error ? e.message : e);
  }
  return nothing();
}
