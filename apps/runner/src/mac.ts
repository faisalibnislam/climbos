// The Mac app's helper. The app starts it when a test is to be played on this Mac and talks to it in lines of JSON over
// stdin and stdout. It is the cloud runner with another way in: the same worker, browser and engine, so there is one of each.
// It never sees the person's sign-in, only the lease of the test it plays.
import { randomUUID } from "node:crypto";
import http from "node:http";
import https from "node:https";
import { createInterface } from "node:readline";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import { CloudError } from "@climbos/cloud/client";
import { heardFor } from "@climbos/cloud/host/heard";
import { MOST_ASKED } from "@climbos/cloud/sizes";
import { ChatBrain, chatApp, chatSummary, ClaudeError, itself, LEAST_COPIED, StreamReader, webAddress, WrongAnswer, type Brain, type Run, type Subject } from "@climbos/engine";
import { clean, parseEml } from "@climbos/email";
import { copyScene, readCopy, scene, SCENE_URL, type Scene } from "@climbos/scenes";
import { carryOn, startErrors } from "@climbos/errors/node";
import { CloudBrowser, launch } from "./browser.ts";
import type { Cloud } from "./gateway.ts";
import { Keeper, type KeepState } from "./keep.ts";
import { isPublic, resolve, startProxy, type Reach } from "./net.ts";
import { tinyOffice } from "./office.ts";
import { pdfPages } from "./subject.ts";
import { tinyFrames } from "./video.ts";
import { Worker, type Claimed } from "./worker.ts";

/** The cloud's own address for requests to Claude, which wakes no runner. It comes with the test, since the app hands that on whole. A website set back to the runner leaves it out. */
type Near = { claude?: string };
export type Play = { do: "play"; /** https://climbos.app */ server: string; /** The runner's address for requests to Claude. */ gateway: string; test: Claimed & Near; /** Cookies of a website the person signed in to on this Mac, as Playwright keeps them. */ signIn?: string };
export type Told = Play | { do: "chat"; id: number; tool: string; arguments: Record<string, unknown>; /** The chat app that calls. */ from?: string; /** It called next_job or start_test, as every new chat does first. */ fresh?: boolean } | { do: "status"; id: number } | { do: "copy"; id: number; ask: CopyAsk };
/** What the page asks of a copy of a website that is saved on this Mac: begin one, see how it goes, send it to climbOS without the pages the person left out, or forget it. */
export type CopyAsk = { do: "begin"; url: string; /** Up to five addresses that must be in it. */ also?: string[] } | { do: "look"; copy: string; /** How many pages the page has already. */ have?: number } | { do: "send"; copy: string; without?: number[]; /** Where climbOS takes it. */ to: string } | { do: "drop"; copy: string };
export type CopyAnswer = { copy: string } | (KeepState & { /** From 0 to 1 while it is on its way. */ sending: number | null }) | CopySent | { problem: string } | null;
export type CopySent = { file: string; url: string; at: number; asked: boolean; pages: { url: string; title: string }[]; /** Pages that were too much for one copy. */ cut: number };
/** What the Mac app shows about a test a chat app plays: the open question, how long it has waited, and when the chat app last called. */
export type ChatStatus = {
  test: { uuid: string; host: string; chat: boolean; question: number | null; since: number | null; researcher: boolean; visitor: number | null; visitors: number; paused: boolean; /** When the chat app last called during this test; null if it hasn't yet. */ called: number | null } | null;
  /** The chat app went quiet, so the test went back to climbOS to wait. */
  back: boolean;
};
export type ToolResult = { content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: "image/jpeg" })[]; isError: boolean };
export type Says = { event: "started" | "ended"; uuid: string; host: string; status?: string } | { event: "refused"; uuid: string; message: string } | { event: "answer"; id: number; result: ToolResult | ChatStatus | CopyAnswer };

const toolResult = (text: string, images: string[] = [], isError = false): ToolResult => ({ content: [{ type: "text", text }, ...images.map((data) => ({ type: "image" as const, data, mimeType: "image/jpeg" as const }))], isError });

/** The few things a test's lease may do, through the website. */
export const leased = (server: string): Cloud => (async (fn: string, args: unknown) => {
  const r = await fetch(`${server}/api/lease`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fn, args }), signal: AbortSignal.timeout(30_000) }).catch(() => null);
  if (!r) throw new CloudError("offline", "climbOS couldn’t be reached. Try again in a minute.");
  const b = (await r.json().catch(() => null)) as { value?: unknown; error?: { code: string; message: string } } | null;
  if (!r.ok || !b || b.error) throw new CloudError(b?.error?.code ?? "server", b?.error?.message ?? "climbOS had a problem. Try again in a minute.");
  return b.value;
}) as Cloud;

/** Claude through climbOS, paid for by the test. What is too large for the cloud goes to the runner. */
export const paid = (gateway: string, test: Pick<Claimed, "uuid" | "lease"> & Near): Brain => ({
  async send(request, signal) {
    const body = JSON.stringify(request), to = (Buffer.byteLength(body) <= MOST_ASKED && test.claude) || gateway;
    const r = await fetch(`${to}/v1/messages`, { method: "POST", signal, body, headers: { authorization: `Bearer ${test.lease}`, "x-climbos-run": test.uuid, "content-type": "application/json" } })
      .catch((e: unknown) => { signal.throwIfAborted(); throw new ClaudeError("climbOS couldn’t be reached. Check this Mac’s internet connection.", { stopsRun: true }); });
    const fail = (e?: { code: string; message: string }) => new ClaudeError(e?.message ?? "climbOS had a problem. Try again in a minute.", e?.code === "credit" || e?.code === "limit" || e?.code === "month" ? { needs: e.code } : { stopsRun: e?.code !== "claude", busy: e?.code === "claude_busy" });
    if (!r.ok || !r.body) throw fail(((await r.json().catch(() => null)) as { error?: { code: string; message: string } } | null)?.error);
    const reader = new StreamReader();
    let cost: number | undefined;
    for await (const l of createInterface({ input: Readable.fromWeb(r.body as ReadableStream) })) {
      if (!l.startsWith("data: ")) continue;
      const event = JSON.parse(l.slice(6)) as { type: string; charged?: number; code: string; message: string };
      if (event.type === "climbos_error") throw fail(event);
      if (event.type === "climbos_charge") cost = (event.charged ?? 0) / 1e6;
      else reader.read(event as Parameters<StreamReader["read"]>[0]);
    }
    return { ...reader.reply, ...(cost === undefined ? {} : { cost }) };
  },
});

/**
 * A website on this Mac or this network may be tested from here, and then its own host is the only one at home that opens, at the addresses found now.
 * One on this Mac itself may use this Mac's other names too. Any other website stays cut off from the network, as in the cloud, so no page can send
 * visitors to the router.
 */
export async function reachFor(url: string): Promise<Reach> {
  const host = new URL(url).hostname, found = (await resolve(host, { allowPrivate: true }).catch(() => [])).map((a) => a.address);
  return found.length > 0 && found.every((a) => !isPublic(a)) ? { host, found } : {};
}

/** Something to tell the person as it is. */
class Refusal extends Error {}
/** Sends a copy to climbOS's own store of files, which answers with its id. Said as it goes, since 60 MB can take a while. */
function sent(to: string, bytes: Uint8Array, on: (part: number) => void): Promise<string> {
  const url = new URL(to), here = ["localhost", "127.0.0.1"].includes(url.hostname), lost = () => new Refusal("The copy couldn’t be sent. Check this Mac’s internet connection, then try again.");
  if (url.protocol !== "https:" && !here) return Promise.reject(lost());
  return new Promise((go, no) => {
    const r = (url.protocol === "https:" ? https : http).request(url, { method: "POST", headers: { "content-type": "application/octet-stream", "content-length": bytes.length }, timeout: 120_000 }, (a) => {
      const parts: Buffer[] = [];
      a.on("data", (p: Buffer) => parts.push(p)).on("error", () => no(lost())).on("end", () => { try { const { storageId } = JSON.parse(Buffer.concat(parts).toString()) as { storageId?: string }; if (a.statusCode !== 200 || !storageId) throw lost(); go(storageId); } catch { no(lost()); } });
    });
    r.on("error", () => no(lost())).on("timeout", () => r.destroy());
    const PIECE = 256 * 1024;
    const next = (at: number) => { if (at >= bytes.length) { r.end(); return; } r.write(bytes.subarray(at, at + PIECE), (e) => { if (!e) { on(Math.min(1, (at + PIECE) / bytes.length)); next(at + PIECE); } }); };
    next(0);
  });
}
/** The place of the visitor whose turn it is, or -1. Where everyone goes through a work side by side, the question says who answers. */
const whoAnswers = (run: Run, q: ChatBrain["question"]) => run.visits.findIndex((v) => (q?.visit ? v.id === q.visit : "browsing" in v.status || "interview" in v.status));

export class Helper {
  private now: { uuid: string; host: string; run: Run; worker: Worker; chat: ChatBrain | null; done: Promise<void> } | null = null;
  private ended: Run | null = null;
  /** When a chat app last called, or the test started. */
  private heard = 0;
  /** When a chat app last called during this test. */
  private called: number | null = null;
  /** The test went back to climbOS because the chat app was away. */
  private back = false;
  /** Who is playing the test in a chat. */
  private from: string | undefined;
  /**
   * `wait` stays under a chat app's own time limit for one tool call, which can be 60 seconds. A chat app that leaves a question
   * open for `quiet` was closed or reached its plan's limit: the test goes back to climbOS and waits for it, and never moves to the paid API.
   */
  constructor(private say: (s: Says) => void, private wait = 40_000, private beat?: number, private quiet = 10 * 60_000, /** Between two pages of a copy. Only climbOS’s own tests wait less. */ private pause?: number) {}
  get busy() { return this.now !== null; }

  async tell(t: Told) {
    if (t.do === "play") await this.play(t);
    else if (t.do === "copy") this.say({ event: "answer", id: t.id, result: await this.copy(t.ask).catch((e: unknown) => ({ problem: e instanceof Refusal ? e.message : "Something went wrong on this Mac. Try again." })) });
    else if (t.do === "status") this.say({ event: "answer", id: t.id, result: this.status() });
    else this.say({ event: "answer", id: t.id, result: await this.chat(t.tool, t.arguments, t.from, t.fresh) });
  }

  /** Reads only: asking doesn't count as the chat app calling. */
  status(): ChatStatus {
    const now = this.now;
    if (!now) return { test: null, back: this.back };
    const engine = now.worker.engine(now.uuid), run = engine?.run ?? now.run, q = now.chat?.question ?? null;
    const at = whoAnswers(run, q);
    return {
      test: { uuid: now.uuid, host: now.host, chat: now.chat !== null, question: q?.number ?? null, since: q ? (now.chat?.since ?? null) : null, researcher: Boolean(q?.schema) && !q?.visit, visitor: at < 0 ? null : at + 1, visitors: run.visits.length, paused: (engine?.pause ?? null) !== null, called: this.called },
      back: this.back,
    };
  }

  /** The one copy that is being saved, or waits to be looked over and sent. It is held in memory alone, so nothing of it is left on this Mac. */
  private kept: { id: string; keeper: Keeper; sending: number | null } | null = null;
  private async copy(ask: CopyAsk): Promise<CopyAnswer> {
    if (ask.do === "begin") {
      const url = webAddress(ask.url);
      if (!url) throw new Refusal("That isn’t a web address.");
      if (this.kept?.keeper.state().stage === "saving" || this.kept?.sending != null) throw new Refusal("This Mac is saving another website. Wait for it, or stop it first.");
      this.kept?.keeper.end();
      const reach = await reachFor(url), proxy = await startProxy(reach);
      let engine: ReturnType<typeof launch> | null = null;
      const keeper = new Keeper(url, (ask.also ?? []).map(String), { engine: () => (engine ??= launch(proxy)), proxy, reach, ...(this.pause === undefined ? {} : { pause: this.pause }) }), id = randomUUID();
      void keeper.done.finally(async () => { await (await engine?.catch(() => null))?.close().catch(() => {}); await proxy.close().catch(() => {}); });
      this.kept = { id, keeper, sending: null };
      return { copy: id };
    }
    const kept = this.kept?.id === ask.copy ? this.kept : null;
    if (ask.do === "drop") { if (kept) { kept.keeper.end(); this.kept = null; } return null; }
    if (!kept) throw new Refusal("That copy isn’t on this Mac any more. Save the website again.");
    if (ask.do === "look") return { ...kept.keeper.state(ask.have), sending: kept.sending };
    if (kept.keeper.state().stage !== "ready" || kept.sending !== null) throw new Refusal("That copy isn’t ready yet.");
    kept.sending = 0;
    try {
      const { bytes, pages, cut } = await kept.keeper.pack(ask.without ?? []);
      if (pages.length < LEAST_COPIED) throw new Refusal(`A copy needs at least ${LEAST_COPIED} pages.`);
      const file = await sent(ask.to, bytes, (p) => { kept.sending = p; });
      const said = { file, url: pages[0]!.url, at: kept.keeper.at.getTime(), asked: kept.keeper.state().asked, pages, cut };
      kept.keeper.end(); if (this.kept === kept) this.kept = null;
      return said;
    } finally { kept.sending = null; }
  }

  private async play({ server, gateway, test, signIn }: Play) {
    // A page is played on the scene's address, so people see its title, or the brand's website it was kept under.
    const { uuid } = test, setup = (JSON.parse(test.body) as Run).setup, cloud = leased(server);
    const host = setup.subject ? (setup.subject.title.trim() || `your ${itself(setup.subject.type, setup.subject.fields.form)}`) : new URL(setup.url).hostname.replace(/^www\./, "");
    if (this.now) {
      await cloud("runs.letGo", { uuid, lease: test.lease, paused: false }).catch(() => {});
      return this.say({ event: "refused", uuid, message: "This Mac is busy with another test. Wait for it to finish." });
    }
    const app = chatApp(setup.visitorModel), chat = app ? new ChatBrain(7 * 24 * 60 * 60_000) : null, reach = /* The website isn’t asked for anything, its name included. */ setup.copy ? {} : await reachFor(setup.url), proxy = await startProxy(reach);
    // The team's key for its own website comes straight here and never by way of the app's window. Without it the visit is one from this network, as it always was.
    const pass = setup.subject || setup.polite || setup.copy ? null : await cloud("passes.leased", { uuid, lease: test.lease }).catch(() => null);
    const worker = new Worker({ cloud, proxy, reach, atOnce: 1, parallel: chat ? 1 : 4, beat: this.beat, hear: (c) => heardFor(cloud, c.uuid, c.lease) });
    const done = worker.play({ ...test, signIn: signIn ?? null, pass }, chat ?? paid(gateway, test)), run = worker.engine(uuid)!.run;
    this.ended = null;
    this.now = { uuid, host, run, worker, chat, done };
    this.say({ event: "started", uuid, host });
    // Then no other Mac goes on with it unasked. A cloud that can't be told now is no reason to stop.
    if (reach.host) void cloud("runs.near", { uuid, lease: test.lease }).catch(() => {});
    this.heard = Date.now(); this.back = false; this.called = null; this.from = undefined;
    const watch = chat ? setInterval(() => { if (chat.question && Date.now() - this.heard > this.quiet) { this.back = true; void this.stop(); } }, Math.min(5000, this.quiet / 4)) : null;
    void done.finally(async () => {
      if (watch) clearInterval(watch);
      this.ended = run;
      this.now = null;
      await proxy.close().catch(() => {});
      this.say({ event: "ended", uuid, host, status: this.ended.status });
    });
  }

  private async chat(tool: string, given: Record<string, unknown>, from?: string, fresh = false): Promise<ToolResult> {
    this.heard = Date.now();
    // A new chat, or another chat app, holds nothing of the test yet. The first to call has everything still to come.
    if (this.now && this.called !== null && (fresh || from !== this.from)) this.now.chat?.forget();
    this.from = from;
    if (this.now) this.called = this.heard;
    try {
      const now = this.now;
      if (tool === "stop_test") {
        if (!now?.chat) throw new WrongAnswer("No test started by a chat app is running.");
        now.worker.engine(now.uuid)?.cancel();
        await now.done;
        return toolResult("The test was stopped. Finished visits are kept in climbOS.");
      }
      if (tool === "start_test" || tool === "next") { if (!now?.chat && !this.ended) throw new WrongAnswer("No test is running. Call next_job to go on with waiting work, or start_test for a new test."); }
      else if (now?.chat) now.chat.answer(tool, given);
      else if (!this.ended) throw new WrongAnswer("No test is running. Call next_job to go on with waiting work, or start_test for a new test."); // an answer that came too late gets the result
      return await this.next();
    } catch (e) { return toolResult(e instanceof WrongAnswer ? e.message : "climbOS had a problem. Call next to go on.", [], true); }
  }
  private async next(): Promise<ToolResult> {
    for (const until = Date.now() + this.wait; Date.now() < until; await new Promise((go) => setTimeout(go, 50))) {
      const now = this.now;
      if (!now && this.back) return toolResult("You were away, so climbOS kept the test waiting. Call next_job to go on with it.");
      if (!now) { const { text, failed } = this.ended ? chatSummary(this.ended) : { text: "No test is running. Call next_job to go on with waiting work, or start_test for a new test.", failed: true }; return toolResult(text, [], failed); }
      const engine = now.worker.engine(now.uuid), q = now.chat?.question;
      if (!engine || !q || engine.pause) continue;
      const at = q.visit ? -1 : whoAnswers(engine.run, q), page = now.chat!.hand()!;
      return toolResult((at < 0 ? "" : `Visitor ${at + 1} of ${engine.run.visits.length}.\n\n`) + page.text, page.images);
    }
    return toolResult(this.now?.worker.engine(this.now.uuid)?.pause ? "The person paused the test in climbOS. Call next to keep waiting." : "climbOS is still working. Call next.");
  }
  /** Gives the test back, so this Mac can go on with it later. */
  async stop() { this.kept?.keeper.end(); const now = this.now; await now?.worker.stop(); await now?.done; }
}

/** The smallest PDF pdf.js reads: one blank page. */
const TINY_PDF = "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";

/** The smallest email with HTML and CSS: reading and cleaning it uses postal-mime, sanitize-html, htmlparser2 and postcss. */
const TINY_EML = "From: Shop <shop@example.com>\r\nSubject: Packed\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<style>.a{color:red}</style><p class=\"a\">Hello <a href=\"https://example.com\">there</a></p>\r\n";

/** The smallest search ad: drawing its results page uses the built-in ads and results. */
const TINY_AD: Subject = { type: "searchAd", title: "emergency plumber", files: [], fields: { headlines: "Open now\nFast repairs\nCall today", descriptions: "We fix leaks.\nDay and night.", finalUrl: "https://larkfield.example/", seed: "check" } };

/** The smallest social ad: drawing its feed uses the built-in posts and their pictures. */
const TINY_POST: Subject = { type: "socialAd", title: "Kettles", text: "Tea in a minute.", files: [], fields: { feed: "photo", name: "Larkfield Kettles", button: "Learn more", finalUrl: "https://larkfield.example/", seed: "check" } };

/** The smallest document of each scene: a proposal and a job post are pasted, and a deck is always a file. */
const TINY_PAPER: Subject = { type: "proposal", title: "Offer", text: "We build it for $4,800.", files: [], fields: { seed: "check" } };
const TINY_JOB: Subject = { type: "jobPost", title: "Night baker", text: "You bake bread by hand.", files: [], fields: { company: "Larkfield Bakery", seed: "check" } };
const TINY_SLIDES: Subject = { type: "deck", title: "Deck", files: [{ name: "a.pdf", mime: "application/pdf", size: 1, asset: "a" }], fields: { seed: "check" } };
/** The smallest app listing, sequence and support exchange: their pages use the built-in apps, the inbox and the sheets. */
const TINY_APP: Subject = { type: "appListing", title: "Loaf Timer", text: "Know when bread is ready.", files: [], fields: { term: "timer", seed: "check" } };
const TINY_SERIES: Subject = { type: "sequence", title: "Welcome", files: ["a.eml", "b.eml", "c.eml"].map((name) => ({ name, mime: "message/rfc822", size: 1, asset: name })), fields: { gaps: "0,2,4", seed: "check" } };
const TINY_REPLY: Subject = { type: "support", title: "Replies", text: "=== Exchange 1 ===\nWhere is my parcel?\n--- reply ---\nIt comes on Friday.", files: [], fields: { seed: "check" } };

async function main() {
  carryOn();
  startErrors({ app: "helper" }); // off unless the Mac app passes SENTRY_DSN, which a release build only does when it has one
  if (process.argv.includes("--check")) { // the release script asks whether everything the helper needs is in the app
    const proxy = await startProxy(), browser = await launch(proxy), page = await browser.newPage();
    await page.setContent("<title>climbOS</title>");
    const picture = await page.screenshot({ type: "jpeg" });
    console.log(`WebKit ${browser.version()}: ${await page.title()}, ${picture.length} bytes`);
    // A one-page PDF drawn as a picture, so a helper packed without pdf.js fails here and not in a person's test.
    const pdf = await pdfPages(new TextEncoder().encode(TINY_PDF), 1, browser);
    console.log(`pdf.js: ${pdf.total} page, ${pdf.pages[0]?.length ?? 0} bytes`);
    // An email read and cleaned, so a helper packed without the email libraries fails here too.
    const email = await parseEml(new TextEncoder().encode(TINY_EML)), cleaned = clean(email, { image: () => null, link: () => "/" });
    console.log(`email: ${email.subject}, ${cleaned.html.length + cleaned.css.length} characters`);
    // A results page drawn on its own address, so a helper packed without the built-in results fails here too.
    const visit = await CloudBrowser.open(browser, "desktop", "none", proxy, undefined, null, "en-US", scene(TINY_AD, [], "desktop"));
    await visit.open(SCENE_URL);
    const ad = await visit.run<{ term: string; results: number }>(`return { term: document.querySelector("input[name=q]").value, results: document.querySelectorAll('h2 a[href^="/result/"]').length }`);
    if (!ad?.results) throw new Error("The results page wasn’t drawn.");
    console.log(`ad: ${ad.term}, ${ad.results} results`);
    await visit.close();
    // A video drawn as stills in its own browser, then a feed drawn as visitors meet it.
    console.log(`video: ${await tinyFrames()} frames`);
    const viewer = await CloudBrowser.open(browser, "phone", "none", proxy, undefined, null, "en-US", scene(TINY_POST, [], "phone"));
    await viewer.open(SCENE_URL);
    const posts = await viewer.run<number>("return document.querySelectorAll('article.post').length");
    if (!posts) throw new Error("The feed wasn’t drawn.");
    console.log(`feed: ${posts} posts`);
    await viewer.close();
    // A PowerPoint file unpacked in its own window, then the scenes of a deck, a document and a job site.
    console.log(`office: ${await tinyOffice(browser)} parts`);
    const slides = scene(TINY_SLIDES, [{ name: "page-1.png", mime: "image/png", bytes: pdf.pages[0]!, from: "a.pdf" }], "desktop");
    const drawn = async (name: string, page: Scene, part: string, at = SCENE_URL) => {
      const reader = await CloudBrowser.open(browser, "desktop", "none", proxy, undefined, null, "en-US", page);
      await reader.open(at);
      if (!(await reader.run<number>("return document.querySelectorAll(part).length", { part }))) throw new Error(`The ${name} scene wasn’t drawn.`);
      await reader.close();
    };
    await drawn("slides", slides, ".sheet img.drawn");
    await drawn("paper", scene(TINY_PAPER, [], "desktop"), ".sheet p");
    await drawn("board", scene(TINY_JOB, [], "desktop"), "a.job");
    console.log("docs: slides paper board");
    // A shelf of apps, the last day of a sequence, and a support reply.
    await drawn("shelf", scene(TINY_APP, [], "desktop"), "a.name");
    await drawn("series", scene(TINY_SERIES, [], "desktop", undefined, undefined, { emails: [email, email, email] }), 'a[href="/d/3/email"]', new URL("/d/3/", SCENE_URL).href);
    await drawn("sheets", scene(TINY_REPLY, [], "desktop", undefined, undefined, { turn: 0 }), ".sheet p");
    console.log("more: shelf series sheets");
    // A page of a website saved and played back, on this Mac alone.
    const page_ = http.createServer((q, r) => { const n = /^\/(\d)?$/.exec(q.url ?? "")?.[1]; r.writeHead(n === undefined && q.url !== "/" ? 404 : 200, { "content-type": "text/html" }).end(`<title>Page ${n ?? 0}</title><nav>${[1, 2, 3].map((x) => `<a href="/${x}">${x}</a>`).join("")}</nav><p>Hello</p>`); });
    await new Promise<void>((go) => page_.listen(0, "127.0.0.1", go));
    const at = `http://127.0.0.1:${(page_.address() as AddressInfo).port}/`, near = await startProxy(await reachFor(at)), other = await launch(near), keeper = new Keeper(at, [], { engine: async () => other, proxy: near, reach: await reachFor(at), pause: 0 });
    await keeper.done;
    const saved = readCopy((await keeper.pack()).bytes);
    page_.closeAllConnections(); page_.close(); await other.close(); await near.close();
    await drawn("copy", copyScene(saved, "desktop"), "nav a", saved.url);
    console.log(`copy: ${saved.pages.length} pages`);
    await browser.close(); await proxy.close();
    return;
  }
  const helper = new Helper((s) => { process.stdout.write(`${JSON.stringify(s)}\n`); });
  process.stdout.on("error", () => {}); // nobody listens after the app crashed, and the test must still be given back
  let on = true;
  const stop = async () => { if (!on) return; on = false; setTimeout(() => process.exit(1), 10_000).unref(); await helper.stop().catch(() => {}); process.exit(0); };
  process.on("SIGTERM", () => void stop());
  const lines = createInterface({ input: process.stdin });
  lines.on("line", (l) => { if (l.trim()) void helper.tell(JSON.parse(l) as Told).catch((e: unknown) => console.error("helper", e instanceof Error ? e.message : e)); });
  lines.on("close", () => void stop()); // the app quit or crashed
}
if (process.env.CLIMBOS_HELPER === "1") void main();
