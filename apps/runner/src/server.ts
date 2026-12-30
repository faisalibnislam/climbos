// The runner: plays cloud tests, passes the Mac app's requests on to Claude, and prints reports as PDF.
import { createHash, timingSafeEqual } from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { cloud, CloudError } from "@climbos/cloud/client";
import { Bad, broke, charged, line, parse, payerOf, TOO_LARGE, wentWrong } from "@climbos/cloud/host/gate";
import { ClaudeError, type Brain, type WalkAsk } from "@climbos/engine";
import { carryOn, reportError, startErrors } from "@climbos/errors/node";
import { chromium } from "playwright";
import { browserEnv, Shared } from "./browser.ts";
import { Crew } from "./crew.ts";
import { send, type Gateway, type Payer } from "./gateway.ts";
import { LookError, Looks, type Also, type Reader } from "./look.ts";
import { startProxy, type Reach } from "./net.ts";
import { doors, LOOKS, stoodStill } from "./doors.ts";
import { Reads, type PageReader } from "./reads.ts";
import { Rest, sleepAfter } from "./rest.ts";
import { signerFrom } from "./sign.ts";
import { type Act, WindowError, Windows } from "./windows.ts";
import { Worker } from "./worker.ts";

const same = (a: string, b: string) => { const h = (x: string) => createHash("sha256").update(x).digest(); return b.length > 0 && timingSafeEqual(h(a), h(b)); };
const json = (res: ServerResponse, status: number, value: unknown) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(value)); };
async function read(req: IncomingMessage, most: number, room?: Room): Promise<string> {
  const parts: Buffer[] = [];
  let size = 0;
  if (Number(req.headers["content-length"] ?? 0) > most) throw TOO_LARGE();
  try {
    for await (const p of req) {
      const n = (p as Buffer).length;
      size += n;
      if (room) room.used += n;
      if (size > most) throw TOO_LARGE();
      if (room && room.used > room.most) throw new Bad(503, "server", "climbOS is busy. Try again in a minute.");
      parts.push(p as Buffer);
    }
    return Buffer.concat(parts).toString("utf8");
  } finally { if (room) room.used -= size; }
}
/** What requests may take of the memory together while they come in. The cloud checks who sent one only once it is read, so anyone could fill it. */
export type Room = { used: number; most: number };
export const incoming: Room = { used: 0, most: 200_000_000 };

async function messages(g: Gateway, req: IncomingMessage, res: ServerResponse) {
  const { by, run } = payerOf((name) => req.headers[name] as string | undefined);
  const request = parse(await read(req, 32_000_000, incoming), run !== null), gone = new AbortController();
  res.on("close", () => { if (!res.writableEnded) gone.abort(); });
  const ready = () => { if (!res.headersSent) res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" }); };
  try {
    const { charge } = await send(g, request, by, run, gone.signal, (e) => { ready(); res.write(line(e)); });
    res.end(charged(charge));
  } catch (e) {
    if (gone.signal.aborted) return;
    const { status, error } = wentWrong(e);
    if (res.headersSent) res.end(broke(error)); else json(res, status, { error });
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

/** Fly ends a connection on which nothing moves for a minute, and a website can take longer to read. */
const BEAT = 15_000;
/** Answers with what `work` gives. While it takes long, a space goes out now and then, which JSON allows at its start. From then on the status is 200, and what went wrong stands in the answer. */
async function slowly(res: ServerResponse, beat: number, work: Promise<unknown>) {
  const timer = setInterval(() => { if (!res.headersSent) res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }); res.write(" "); }, beat);
  res.on("close", () => clearInterval(timer));
  try { const value = await work; clearInterval(timer); if (res.headersSent) res.end(JSON.stringify(value)); else json(res, 200, value); }
  catch (e) { clearInterval(timer); if (!res.headersSent) throw e; const known = e instanceof LookError || e instanceof Bad; if (!known) console.error("look", e instanceof Error ? e.message : e); res.end(JSON.stringify({ error: known ? { code: e.code, message: e.message } : { code: "server", message: "climbOS had a problem. Try again in a minute." } })); }
}

/** The longest task a guide is given, in letters. */
const MOST_TASK = 500;
/** What a walk is asked for, and who pays for its guide: the same as with /v1/messages, though in the body, since the header says there that it is the web server. The web server has checked the person and the address, and this only that it can be read. */
function walkOf(raw: string): { ask: WalkAsk; by: Payer } {
  let a: Partial<Record<keyof WalkAsk | "by", unknown>> | null;
  try { a = JSON.parse(raw) as typeof a; } catch { throw new Bad(400, "invalid", "That request can’t be read."); }
  const task = typeof a?.task === "string" ? a.task.toWellFormed().trim() : "";
  if (!a || (a.device !== "desktop" && a.device !== "phone")) throw new Bad(400, "invalid", "That request can’t be read.");
  if (!task || task.length > MOST_TASK) throw new Bad(400, "invalid", task ? `Keep the task under ${MOST_TASK} characters.` : "Say what the walk should do.");
  const { token, act } = (a.by && typeof a.by === "object" ? a.by : {}) as { token?: unknown; act?: unknown }, team = typeof a.team === "string" ? a.team.slice(0, 200) : "";
  const { by } = payerOf((name) => (name === "authorization" ? (typeof token === "string" ? `Bearer ${token}` : null) : name === "x-climbos-team" ? team : name === "x-climbos-act" && act ? encodeURIComponent(JSON.stringify(act).toWellFormed()) : null));
  return { by, ask: { url: String(a.url ?? ""), task, device: a.device, ...(team ? { team } : {}), ...(typeof a.model === "string" ? { model: a.model.slice(0, 80) } : {}) } };
}
export function serve(g: Gateway, worker: { readonly busy: number } | null, secret: string, port: number, windows: Windows | null = null, sleep: { rest: Rest; /** What the cloud signs its wake-up calls with. */ secret: string } | null = null, /** Reads pages for the marketing critics, briefs, Search check and the Design council, and walks through them for the last. */ looks: PageReader | null = null, beat = BEAT): Promise<http.Server> {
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
      if (req.method === "POST" && (path === "/look" || path === "/site") && looks) {
        ours(req);
        let ask: { url?: unknown; /** Words of this many pages of the website, in place of one look at this one. */ pages?: unknown; /** Other pages to read beside it, or alone when there is no page of one's own. */ also?: unknown; /** Whose read it is: one at a time for each, and their key for their own website goes along. The web server has checked that they are in it. An older one doesn't say. */ team?: unknown; /** Only whether the page lets climbOS in. */ enters?: unknown; /** For the Design council: the open menu too, and with every picture its size and what stands on it. */ council?: unknown; /** With `council`: the address is a prototype's link, to be opened on this device alone. */ prototype?: unknown; device?: unknown } | null;
        try { ask = JSON.parse(await read(req, 30_000)) as typeof ask; } catch (e) { if (e instanceof Bad) throw e; throw new Bad(400, "invalid", "That request can’t be read."); }
        const of: Reader = { ...(typeof ask?.team === "string" ? { team: ask.team.slice(0, 200) } : {}), ...(path === "/look" && ask?.council === true ? { council: true as const } : {}) };
        // An address of its own: a runner that doesn't know this check says so, in place of doing something else.
        if (path === "/site") return await slowly(res, beat, looks.check(String(ask?.url ?? ""), of));
        if (of.council && ask?.prototype === true) {
          if (ask.device !== "desktop" && ask.device !== "phone") throw new Bad(400, "invalid", "That request can’t be read.");
          return await slowly(res, beat, looks.prototype(String(ask.url ?? ""), ask.device, of));
        }
        const url = String(ask?.url ?? ""), most = Math.floor(Number(ask?.pages)), also = Array.isArray(ask?.also) ? ask.also.map((x: { url?: unknown; rival?: unknown } | null): Also => ({ url: String(x?.url ?? ""), rival: x?.rival === true })) : [];
        return await slowly(res, beat, ask?.enters === true ? looks.enters(url, of) : most > 0 ? looks.site(url, most, of).then((pages) => ({ pages })) : also.length ? looks.pages(ask?.url === undefined ? null : url, also, of) : looks.page(url, of));
      }
      if (req.method === "POST" && path === "/walk" && looks) {
        ours(req);
        // Who pays stays here. The process that walks isn't told.
        const { ask, by } = walkOf(await read(req, 30_000)), gone = new AbortController();
        const brain: Brain = { async send(request, signal) { const { reader, charge } = await send(g, request, by, null, signal); return { ...reader.reply, ...(charge ? { cost: charge.charged / 1e6 } : {}) }; } };
        res.on("close", () => { if (!res.writableEnded) gone.abort(new Error("Whoever asked has gone.")); });
        return await slowly(res, beat, looks.walk(ask, ask.team ? { team: ask.team } : {}, brain, gone.signal).catch((e: unknown) => {
          if (!(e instanceof ClaudeError || e instanceof CloudError)) throw e;
          const { status, error } = wentWrong(e);
          throw new Bad(status, error.code, error.message);
        }));
      }
      throw new Bad(404, "not_found", "Nothing here.");
    })().catch((e: unknown) => {
      if (res.headersSent) return void res.destroy();
      if (e instanceof Bad) return json(res, e.status, { error: { code: e.code, message: e.message } });
      if (e instanceof WindowError) return json(res, e.code === "busy" ? 503 : e.code === "gone" ? 404 : 400, { error: { code: e.code, message: e.message } });
      if (e instanceof LookError) return json(res, e.code === "busy" ? 503 : 400, { error: { code: e.code, message: e.message } });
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
  const proxy = await startProxy(reach), how = { cloud: c, reach, atOnce: Number(process.env.RUNS_AT_ONCE ?? 2), parallel: Number(process.env.VISITORS_AT_ONCE ?? 4), handOver: LEAVING }, pass = (team: string, host: string) => c("passes.forReader", { team, host });
  // Each test and each read of a website in a process of its own, which makes its own signer. ONE_PROCESS=1 goes back to doing it all in this one, without another deploy of the code.
  const one = process.env.ONE_PROCESS === "1", signer = signerFrom(process.env), worker = one ? new Worker({ ...how, signer, gateway, proxy }) : new Crew(how), reads = one ? null : new Reads({ reach, pass });
  const windows = new Windows(proxy), looks = reads ?? new Looks(proxy, { reach, signer, pass }), rest = new Rest(sleepAfter(process.env.SLEEP_AFTER)), server = await serve(gateway, worker, need("RENDER_SECRET"), Number(process.env.PORT ?? 8080), windows, { rest, secret: need("RUNNER_SECRET") }, looks);
  let on = true;
  const stop = async () => {
    if (!on) return;
    on = false;
    server.close();
    await Promise.all([worker.stop(), windows.stop()]);
    reads?.stop();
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
    if (on && rest.due(!looked || worker.busy > 0 || windows.count > 0 || looks.count > 0)) { console.log("climbOS runner has nothing to do and goes to sleep"); return await stop(); }
    await new Promise((go) => setTimeout(go, 3000));
  }
}
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop()!)) void main();
