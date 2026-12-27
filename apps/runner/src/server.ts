// The runner: plays cloud tests, passes the Mac app's requests on to Claude, and prints reports as PDF.
import { createHash, timingSafeEqual } from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { cloud, CloudError } from "@climbos/cloud/client";
import { ClaudeError, jobs, MOST_SEARCHES, type Request } from "@climbos/engine";
import { carryOn, reportError, startErrors } from "@climbos/errors/node";
import { chromium } from "playwright";
import { browserEnv, Shared } from "./browser.ts";
import { send, type Gateway } from "./gateway.ts";
import { startProxy, type Reach } from "./net.ts";
import { doors, LOOKS, stoodStill } from "./doors.ts";
import { Rest, sleepAfter } from "./rest.ts";
import { type Act, WindowError, Windows } from "./windows.ts";
import { Worker } from "./worker.ts";

const same = (a: string, b: string) => { const h = (x: string) => createHash("sha256").update(x).digest(); return b.length > 0 && timingSafeEqual(h(a), h(b)); };
class Bad extends Error { constructor(readonly status: number, readonly code: string, message: string) { super(message); } }
const json = (res: ServerResponse, status: number, value: unknown) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(value)); };
async function read(req: IncomingMessage, most: number, room?: Room): Promise<string> {
  const parts: Buffer[] = [];
  let size = 0;
  if (Number(req.headers["content-length"] ?? 0) > most) throw new Bad(413, "too_large", "That request is too large.");
  try {
    for await (const p of req) {
      const n = (p as Buffer).length;
      size += n;
      if (room) room.used += n;
      if (size > most) throw new Bad(413, "too_large", "That request is too large.");
      if (room && room.used > room.most) throw new Bad(503, "server", "climbOS is busy. Try again in a minute.");
      parts.push(p as Buffer);
    }
    return Buffer.concat(parts).toString("utf8");
  } finally { if (room) room.used -= size; }
}
/** What requests may take of the memory together while they come in. The cloud checks who sent one only once it is read, so anyone could fill it. */
export type Room = { used: number; most: number };
export const incoming: Room = { used: 0, most: 200_000_000 };

/** Only what climbOS's own engine asks for. The gateway isn't a general way to use Claude. */
function parse(raw: string, test: boolean): Request {
  let b: Partial<Request>;
  try { b = JSON.parse(raw) as Partial<Request>; } catch { throw new Bad(400, "invalid", "That request can’t be read."); }
  // Only a test may search the web, with a plain question and nothing else.
  const s = b?.search, asks = test && typeof s === "object" && s !== null && Number.isInteger(s.most) && s.most > 0 && s.most <= MOST_SEARCHES && (s.country === undefined || /^[A-Z]{2}$/.test(s.country)) && !b.system?.length && !b.tools?.length && !b.schema;
  if (b?.search && !asks) throw new Bad(400, "invalid", "That request can’t be read.");
  const ok = b && typeof b.model === "string" && Array.isArray(b.system) && Array.isArray(b.messages) && b.messages.length > 0 && Array.isArray(b.tools) && ["low", "medium", "high"].includes(b.effort ?? "")
    && Number.isInteger(b.maxTokens) && b.maxTokens! > 0 && b.maxTokens! <= 96_000 && (b.schema === null || typeof b.schema === "object") && (b.tools.length > 0 || b.schema || asks);
  if (!ok) throw new Bad(400, "invalid", "That request can’t be read.");
  return { model: b.model!, system: b.system!, messages: b.messages!, tools: b.tools!, schema: b.schema ?? null, effort: b.effort!, maxTokens: b.maxTokens!, pastLimit: b.pastLimit === true, job: jobs.some((j) => j.id === b.job) ? b.job : undefined, ...(asks ? { search: { most: s.most, ...(s.country ? { country: s.country } : {}) } } : {}) };
}

/** What the person is doing, such as one Create visitors, so its calls show as one line in Spending. */
function action(header: string | string[] | undefined) {
  try {
    const a = JSON.parse(decodeURIComponent(String(header ?? ""))) as Record<string, unknown>;
    return typeof a.id === "string" && typeof a.label === "string" && typeof a.kind === "string" ? { act: { id: a.id.slice(0, 80), label: a.label.slice(0, 160), kind: a.kind.slice(0, 20) } } : {};
  } catch { return {}; }
}

async function messages(g: Gateway, req: IncomingMessage, res: ServerResponse) {
  const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1], team = String(req.headers["x-climbos-team"] ?? ""), run = String(req.headers["x-climbos-run"] ?? "") || null;
  // A test played on a Mac pays with its lease. The web server pays for a person, and then there is no test.
  const by = run ? { lease: token ?? "" } : { token: token ?? "", team, ...action(req.headers["x-climbos-act"]) };
  if (!token || (!run && !team)) throw new Bad(401, "signed_out", "Sign in to climbOS first.");
  const request = parse(await read(req, 32_000_000, incoming), run !== null), gone = new AbortController();
  res.on("close", () => { if (!res.writableEnded) gone.abort(); });
  const line = (v: { type: string }) => `event: ${v.type}\ndata: ${JSON.stringify(v)}\n\n`;
  const ready = () => { if (!res.headersSent) res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" }); };
  try {
    const { charge } = await send(g, request, by, run, gone.signal, (e) => { ready(); res.write(line(e)); });
    res.end(line({ type: "climbos_charge", ...(charge ?? {}) } as { type: string }));
  } catch (e) {
    if (gone.signal.aborted) return;
    const error = e instanceof ClaudeError ? { code: e.needs ?? (e.busy ? "claude_busy" : e.stopsRun ? "claude_down" : "claude"), message: e.message } : e instanceof CloudError ? { code: e.code, message: e.message } : null;
    if (!error) { console.error("gateway", e instanceof Error ? e.message : e); }
    const shown = error ?? { code: "server", message: "climbOS had a problem. Try again in a minute." };
    if (res.headersSent) res.end(line({ type: "climbos_error", ...shown } as { type: string }));
    else json(res, { credit: 402, limit: 402, month: 402, signed_out: 401, forbidden: 403, suspended: 403, not_found: 404, invalid: 400, slow_down: 429 }[shown.code] ?? 503, { error: shown });
  }
}

export const printer = new Shared(() => chromium.launch({ env: browserEnv() }));
/** Prints a report climbOS wrote. Scripts are off and nothing is fetched, so the page is only what was sent. A page that sets its own size (the slides) keeps it. */
export async function pdf(html: string): Promise<Buffer> {
  const browser = await printer.get();
  const context = await browser.newContext({ javaScriptEnabled: false, offline: true, colorScheme: "light" });
  try {
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: "load", timeout: 30_000 });
    return await page.pdf({ format: "Letter", margin: { top: "48px", bottom: "48px", left: "48px", right: "48px" }, printBackground: true, tagged: true, preferCSSPageSize: true });
  } finally { await context.close(); }
}

export function serve(g: Gateway, worker: Worker | null, secret: string, port: number, windows: Windows | null = null, sleep: { rest: Rest; /** What the cloud signs its wake-up calls with. */ secret: string } | null = null): Promise<http.Server> {
  const ours = (req: IncomingMessage, by = secret) => { if (!same(/^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "", by)) throw new Bad(401, "forbidden", "No."); };
  /** Sign-in windows, driven by the web server for the person it has checked. `owner` ties a window to that person. */
  const window = async (req: IncomingMessage, res: ServerResponse, w: Windows) => {
    const raw = await read(req, 900_000);
    let b: { do: string; person?: unknown; owner: string; id: string; url: string; state?: string; acts: Act[]; seen: string };
    try { b = JSON.parse(raw) as typeof b; } catch { throw new Bad(400, "invalid", "That request can’t be read."); }
    if (!b || typeof b !== "object") throw new Bad(400, "invalid", "That request can’t be read.");
    const owner = String(b.owner ?? "");
    if (!owner) throw new Bad(400, "invalid", "That request can’t be read.");
    if (b.do === "open") return json(res, 200, { id: await w.open(owner, String(b.url), b.state, typeof b.person === "string" && b.person ? b.person : owner) });
    const id = String(b.id), machine = w.elsewhere(id);
    if (machine) return void res.writeHead(200, { "fly-replay": `instance=${machine.replace(/[^a-z0-9]/gi, "")}` }).end();
    if (b.do === "act") { await w.act(owner, id, Array.isArray(b.acts) ? b.acts : []); return json(res, 200, {}); }
    if (b.do === "look") return json(res, 200, await w.look(owner, id, String(b.seen ?? "")));
    if (b.do === "keep") return json(res, 200, { state: await w.keep(owner, id) });
    if (b.do === "close") { await w.drop(owner, id); return json(res, 200, {}); }
    throw new Bad(400, "invalid", "That request can’t be read.");
  };
  const server = http.createServer((req, res) => {
    const path = (req.url ?? "").split("?")[0];
    // Fly's own health checks come every 15 seconds and don't count as work. Nor does a request that is refused.
    if (sleep && path !== "/health") { const end = sleep.rest.begin(); res.on("close", () => end(res.statusCode < 400)); }
    void (async () => {
      if (req.method === "GET" && path === "/health") return json(res, 200, { ok: true, playing: worker?.busy ?? 0 });
      if (req.method === "POST" && path === "/wake" && sleep) { ours(req, sleep.secret); return json(res, 200, { ok: true }); }
      if (req.method === "POST" && path === "/v1/messages") return await messages(g, req, res);
      if (req.method === "POST" && path === "/pdf") {
        ours(req);
        const file = await pdf(await read(req, 60_000_000));
        return void res.writeHead(200, { "content-type": "application/pdf", "content-length": file.length }).end(file);
      }
      if (req.method === "POST" && path === "/window" && windows) { ours(req); return await window(req, res, windows); }
      throw new Bad(404, "not_found", "Nothing here.");
    })().catch((e: unknown) => {
      if (res.headersSent) return void res.destroy();
      if (e instanceof Bad) return json(res, e.status, { error: { code: e.code, message: e.message } });
      if (e instanceof WindowError) return json(res, e.code === "busy" ? 503 : e.code === "gone" ? 404 : 400, { error: { code: e.code, message: e.message } });
      console.error("request", path, e instanceof Error ? e.message : e);
      json(res, 500, { error: { code: "server", message: "climbOS had a problem. Try again in a minute." } });
    });
  });
  server.requestTimeout = 120_000;
  return new Promise((done) => server.listen(port, () => done(server)));
}

/** How long a test waits for Claude's answers when this machine stops. With the last save that is 35 seconds at most, and Fly kills it after 60 (kill_timeout in fly.toml). */
const LEAVING = 25_000;
async function main() {
  carryOn();
  startErrors({ app: "runner" }); // off until SENTRY_DSN is set
  const need = (name: string) => { const v = process.env[name]; if (!v) throw new Error(`${name} is not set`); return v; };
  const c = cloud("runner", need("CLOUD_URL"), need("RUNNER_SECRET")), reach: Reach = { allowPrivate: process.env.ALLOW_PRIVATE === "for-tests-only" && process.env.NODE_ENV !== "production" };
  const gateway: Gateway = { cloud: c, key: process.env.ANTHROPIC_API_KEY, baseURL: process.env.ANTHROPIC_BASE_URL };
  const proxy = await startProxy(reach), worker = new Worker({ cloud: c, gateway, proxy, reach, atOnce: Number(process.env.RUNS_AT_ONCE ?? 2), parallel: Number(process.env.VISITORS_AT_ONCE ?? 4), handOver: LEAVING });
  const windows = new Windows(proxy), rest = new Rest(sleepAfter(process.env.SLEEP_AFTER)), server = await serve(gateway, worker, need("RENDER_SECRET"), Number(process.env.PORT ?? 8080), windows, { rest, secret: need("RUNNER_SECRET") });
  let on = true;
  const stop = async () => {
    if (!on) return;
    on = false;
    server.close();
    await Promise.all([worker.stop(), windows.stop()]);
    await proxy.close();
    process.exit(0);
  };
  process.on("SIGTERM", () => void stop());
  process.on("SIGINT", () => void stop());
  // Nothing else notices: a machine without memory answers nobody, and goes on as if nothing had happened.
  const look = stoodStill((what) => { console.error(what); reportError(new Error(what)); });
  setInterval(() => look(Date.now(), doors.inside), LOOKS).unref();
  console.log("climbOS runner is ready");
  while (on) {
    const looked = await worker.look().then(() => true, (e: unknown) => { console.error("claim", e instanceof Error ? e.message : e); return false; });
    // The line was empty a moment ago. Leaving with code 0 keeps Fly from starting it again until a request comes in.
    if (on && rest.due(!looked || worker.busy > 0 || windows.count > 0)) { console.log("climbOS runner has nothing to do and goes to sleep"); return await stop(); }
    await new Promise((go) => setTimeout(go, 3000));
  }
}
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop()!)) void main();
