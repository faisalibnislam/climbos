// The test of the marketing critics: twelve made-up pieces with faults put in on purpose, each reviewed twice, and how much of it the critics found. Two texts are also held against an earlier review of them.
// pnpm bench:critics            what the last run found
// pnpm bench:critics run        reviews them, with the owner's key from .env.bench   --only bakery-box,ad-tea  --times 2  --tag name  --against <file>  --check <model>  --report <model>
// A run stops by itself at $5, inside the bench's own limit. Nothing here is part of a test that runs by itself.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { inCredit } from "@climbos/cloud/money";
import { compareReviews, dollars, imageScale, materialOf, review, suggestCritics, viewport, type Brain, type Shot, type Take } from "@climbos/engine";
import { webkit } from "playwright";
import { browserEnv } from "../src/browser.ts";
import { send } from "../src/gateway.ts";
import { Budget, FOLDER, LIMIT } from "./budget.ts";
import { KEY, SECOND_KEY } from "./critics-key.ts";
import { PIECES, pieceMaterial, SECONDS, type Piece, type Second } from "./critics-pieces.ts";
import { comparedLine, compareOf, report, rowOf, type Compare, type Result, type Row } from "./critics-score.ts";

/** The most one run spends, in dollars, and the longest one review may take, as on the web server. */
export const MOST = 5;
const LONGEST = 280_000, ENV = fileURLToPath(new URL("../.env.bench", import.meta.url)), RESULTS = `${FOLDER}critics/`;
type Use = { check: string; report: string };
type Drawn = { shots: Shot[]; pictures: Map<string, Uint8Array> };
export type Saved = { at: string; tag: string; use: Use; /** Whether every review was made. */ whole: boolean; rows: Row[]; results: Record<string, Result[]>; /** What became of earlier points in texts that were worked on. Missing in runs from before that. */ compared?: Compare[] };

/** Reviews the pieces, two at a time, and scores them. When the money is used up, or an answer can't be had, the pieces that are done still count. */
export async function runPieces(o: { brain: Brain; use: Use; pieces: readonly Piece[]; times: number; draw: (html: string) => Promise<Drawn>; say?: (line: string) => void }): Promise<Pick<Saved, "whole" | "rows" | "results">> {
  const results: Record<string, Result[]> = {}, line = [...o.pieces];
  let whole = true, broke = false;
  const once = async (p: Piece, seen: Drawn): Promise<Result> => {
    const material = pieceMaterial(p, seen.shots), started = Date.now(), cost = { dollars: 0, requests: 0 }, takes: Take[] = [], seats = suggestCritics(p.ask);
    const brain: Brain = { send: async (r, signal) => { const reply = await o.brain.send(r, signal); cost.dollars += dollars(reply.model, reply.usage); cost.requests++; return reply; } };
    const advice = await review({ brain, use: o.use, ask: p.ask, material, seats, have: [], pictures: seen.pictures, signal: AbortSignal.timeout(LONGEST), keep: async (t) => { takes.push(t); } });
    return { takes, advice, dollars: cost.dollars, credits: inCredit(cost.dollars, cost.requests) * 100, seconds: (Date.now() - started) / 1000 };
  };
  await Promise.all([0, 1].map(async () => {
    for (let p = line.shift(); p; p = line.shift()) for (let n = 0; n < o.times; n++) {
      if (broke) { whole = false; break; }
      try {
        const got = await once(p, p.html ? await o.draw(p.html) : { shots: [], pictures: new Map() }); (results[p.id] ??= []).push(got);
        o.say?.(`${p.id}, review ${n + 1}: ${got.credits.toFixed(0)} credits, ${Math.round(got.seconds)} s`);
      } catch (e) { whole = false; if ((e as { needs?: string }).needs === "limit") broke = true; o.say?.(`${p.id}, review ${n + 1}: ${broke ? "the money for this run is used up" : e instanceof Error ? e.message : e}`); }
    }
  }));
  return { whole, results, rows: o.pieces.flatMap((p) => (results[p.id] ? [rowOf(p.id, results[p.id]!, KEY[p.id]!)] : [])) };
}

/** Holds the second texts against what was asked of the first ones, one after the other. One that can't be judged is left out. */
export async function runSeconds(o: { brain: Brain; use: Use; seconds: readonly Second[]; times: number; say?: (line: string) => void }): Promise<Compare[]> {
  const all: Compare[] = [];
  for (const x of o.seconds) for (let n = 0; n < o.times; n++) try {
    const got = await compareReviews(o.brain, o.use.report, x.ask, materialOf(x.ask), [], x.before, AbortSignal.timeout(LONGEST)); all.push(compareOf(x.id, got.points, SECOND_KEY[x.id]!));
  } catch (e) { o.say?.(`${x.id}, comparison ${n + 1}: ${e instanceof Error ? e.message : e}`); if ((e as { needs?: string }).needs === "limit") return all; }
  return all;
}

/** Draws a page of the bench as the runner would see it: up to three screens on a computer and two on a phone. It fetches nothing. */
export async function drawer(): Promise<{ draw: (html: string) => Promise<Drawn>; close: () => Promise<void> }> {
  const browser = await webkit.launch({ env: browserEnv() });
  return { close: () => browser.close(), draw: async (html) => {
    const shots: Shot[] = [], pictures = new Map<string, Uint8Array>();
    for (const device of ["desktop", "phone"] as const) {
      const context = await browser.newContext({ viewport: viewport(device), deviceScaleFactor: imageScale(device), offline: true });
      try {
        const page = await context.newPage(); await page.setContent(html);
        const tall = await page.evaluate("document.documentElement.scrollHeight") as number, { height } = viewport(device);
        for (let n = 0; n < (device === "desktop" ? 3 : 2) && (n === 0 || n * height * 0.9 < tall - height * 0.1); n++) { await page.evaluate(`scrollTo(0, ${n * height * 0.9})`); const id = `S${shots.length + 1}`; shots.push({ id, device, at: n ? "down" : "top" }); pictures.set(id, new Uint8Array(await page.screenshot({ type: "jpeg", quality: 80 }))); }
      } finally { await context.close(); }
    }
    return { shots, pictures };
  } };
}

const files = () => (existsSync(RESULTS) ? readdirSync(RESULTS).filter((f) => f.endsWith(".json")).sort() : []), load = (file: string) => JSON.parse(readFileSync(existsSync(file) ? file : `${RESULTS}${file}`, "utf8")) as Saved;
/** Why a run can't start, or null. Only the owner's own file with the key opens it: a key that happens to be in the shell doesn't. */
export const refusal = (file = ENV, key = process.env.ANTHROPIC_API_KEY): string | null => (existsSync(file) && key ? null : `The test of the critics spends real money, so it needs the owner's key. Put it in ${file} after ANTHROPIC_API_KEY=`);

async function main() {
  const { values: o, positionals } = parseArgs({ allowPositionals: true, options: { only: { type: "string" }, times: { type: "string", default: "2" }, tag: { type: "string", default: "run" }, against: { type: "string" }, check: { type: "string", default: "claude-sonnet-5-6" }, report: { type: "string", default: "claude-opus-5-6" } } });
  const last = files().at(-1);
  if (positionals[0] !== "run") { if (!last) return console.log("The critics haven't been tested yet."); const now = load(last), before = o.against ?? files().at(-2); return console.log(`${last}\n\n${report(now.rows, KEY, before ? load(before).rows : [])}\n${comparedLine(now.compared ?? [])}`); }
  const no = refusal();
  if (no) { console.error(no); process.exitCode = 1; return; }
  const only = o.only?.split(","), pieces = PIECES.filter((p) => !only || only.includes(p.id)), use = { check: o.check!, report: o.report! }, times = Math.min(5, Math.max(1, Math.floor(Number(o.times)) || 2)), before = o.against ?? last, earlier = before ? load(before).rows : [];
  const budget = new Budget(LIMIT); budget.only(MOST); budget.purpose = `critics ${o.tag}`;
  const leave = () => { budget.close(); process.exit(130); }; process.on("SIGINT", leave).on("SIGTERM", leave);
  const gateway = budget.gateway(process.env.ANTHROPIC_API_KEY!), brain: Brain = { send: async (r, signal) => (await send(gateway, r, { lease: "bench" }, null, signal)).reader.reply };
  let pen: Awaited<ReturnType<typeof drawer>> | undefined;
  try {
    pen = await drawer();
    const got = await runPieces({ brain, use, pieces, times, draw: pen.draw, say: (l) => console.log(l) }), compared = await runSeconds({ brain, use, seconds: SECONDS.filter((x) => !only || only.includes(x.id)), times, say: (l) => console.log(l) }), at = new Date().toISOString(), file = `${RESULTS}${at.slice(0, 19).replace(/\D/g, "")}-${o.tag!.replace(/[^\w-]/g, "")}.json`;
    mkdirSync(RESULTS, { recursive: true }); writeFileSync(file, JSON.stringify({ at, tag: o.tag!, use, ...got, compared } satisfies Saved));
    console.log(`\n${report(got.rows, KEY, earlier)}\n${comparedLine(compared)}\n${got.whole ? "" : "\nNot every review was made, so these figures are of a part.\n"}\nKept in ${file}`);
  } finally { await pen?.close(); budget.close(); console.log(`Spent so far: $${budget.spent.toFixed(2)} of $${LIMIT}.`); }
}
if (process.argv[1] && import.meta.url === new URL(`file://${encodeURI(process.argv[1])}`).href) await main();
