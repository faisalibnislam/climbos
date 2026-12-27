// Plays the tests that need no browser: what is read, watched, heard or looked at part by part. An action here does what the runner does for a website:
// it takes a test from the line, holds its lease, saves every step and pays through the same two calls. It never uses Node, and it has 64 MB and 30 minutes.
import { v } from "convex/values";
import { ClaudeError, OwnFault, Stopped, StoppedByOwner } from "@climbos/engine";
import { CloudError } from "../client";
import { calls } from "../host/calls";
import { tools, type Hear } from "../host/here";
import { filesOf, host, steady, type Claimed } from "../host/hosted";
import { listenTo, Turn } from "../host/listen";
import { internal } from "./_generated/api";
import { internalAction, type ActionCtx } from "./_generated/server";
import { MINUTE } from "./lib";
import { books } from "./listen";

/** Tests played here at once, for all customers together, and visitors of one test at once: 64 requests to Claude at most, so other scheduled jobs always have room. */
export const HERE = 8, EACH = 8;
/** How long one action plays before it hands the test to the next. Convex ends an action after 30 minutes. */
export const TURN = 18 * MINUTE;
/** Then, how long it waits for what Claude or Google is answering, which is paid for. A long report takes minutes. */
const LANDS = 9 * MINUTE;
/** How long a test that waits for its owner keeps its place here. */
export const WAITS = MINUTE;
/** The most bytes of pictures one action hands to the second look at the findings. Visitors get theirs as links. */
const SHOWN = 6_000_000;

/** Plays one test until it ends, waits for its owner or this action's turn is over. Then it is given back, and the next action goes on after its last saved step. */
async function play(ctx: ActionCtx, claim: Claimed) {
  const cloud = calls(ctx), { uuid, lease } = claim, from = Date.now();
  // The address is only another one for climbOS's own checks on a computer of its own.
  const listening = new Turn(), hear: Hear = (...a) => listenTo({ cloud, books: books(ctx), turn: listening, uuid, lease, base: process.env.GOOGLE_AI_BASE_URL }, ...a);
  const played = host(claim, { cloud, gateway: { cloud, key: process.env.ANTHROPIC_API_KEY, baseURL: process.env.ANTHROPIC_BASE_URL }, parallel: EACH, pauseLimit: Infinity, links: true, shown: SHOWN }, (at) => tools(at, hear));
  // The test is read by now. Fifty visits as text beside the same visits as objects would be memory for nothing.
  Object.assign(claim, { body: "", visits: [], previous: null });
  let clock: ReturnType<typeof setInterval> | undefined, paused: number | null = null;
  const turn = new Promise<true>((end) => {
    clock = setInterval(() => {
      const now = Date.now();
      paused = played.engine.pause ? (paused ?? now) : null;
      if (now - from >= TURN || (paused !== null && now - paused >= WAITS)) end(true);
    }, 1000);
  });
  const goesOn = await Promise.race([played.done.then(() => false), turn]);
  clearInterval(clock);
  if (!goesOn) return;
  // Google's answers are paid for like Claude's, so they are waited for too, in the same time.
  const ends = Date.now() + LANDS;
  await listening.land(LANDS);
  const waits = await played.handOver(Math.max(1000, ends - Date.now()));
  // It may have ended in the meantime. Then there is nothing to give back.
  await steady(() => cloud("runs.letGo", { uuid, lease, paused: waits })).catch((e: unknown) => { if (!(e instanceof CloudError) || e.code !== "lost_lease") throw e; });
}

/**
 * Takes one test from the line and plays it. It asks for another look at once, for the next test in line, and again when it is done, for whoever waited for
 * its place or for this very test, handed over. The one that finds nothing asks for none. When an action dies, `wake.tick` starts another.
 */
export const look = internalAction({
  args: {},
  returns: v.null(),
  handler: async (ctx): Promise<null> => {
    const claim: Claimed | null = await ctx.runMutation(internal.runs.claimHere, { most: HERE });
    if (!claim) return null;
    const { uuid } = claim, next = () => ctx.scheduler.runAfter(0, internal.play.look, {});
    try { await next(); await play(ctx, claim); }
    // Its lease runs out within a minute, and it counts as an action that died.
    catch (e) { console.error("play", uuid, e instanceof Error ? e.message : e); }
    await next();
    return null;
  },
});

/** How often whoever listens for a Mac says that it is there, and hears whether it is still wanted. */
const SAYS = 10_000;
/**
 * Listens to the film or the recording of a test that a Mac plays, as `play` does for one that is played here. The Mac asks for the result (`wanted` in listen.ts).
 * When the Mac gave the test back, or this action's turn is over, what Google is answering is waited for and kept, and the next one goes on after it.
 */
export const hear = internalAction({
  args: { uuid: v.string(), lease: v.string() },
  returns: v.null(),
  handler: async (ctx, a): Promise<null> => {
    const cloud = calls(ctx), from = Date.now(), turn = new Turn(), stop = new AbortController(), all = books(ctx), keys = new Set<string>();
    let said: string | undefined, leaving = false;
    const leave = async () => { if (leaving) return; leaving = true; await turn.land(LANDS); stop.abort(new Stopped()); };
    const look = async () => {
      const how = await ctx.runMutation(internal.listen.stands, { ...a, said });
      if (how === "stopped") stop.abort(new StoppedByOwner());
      else if (how === "lost" || Date.now() - from >= TURN) await leave();
    };
    const clock = setInterval(() => void look().catch(() => {}), SAYS);
    let over: { keys?: string[]; why?: string; needs?: "credit" | "limit" | "month"; busy?: boolean; ours?: boolean } | undefined;
    try {
      const run = JSON.parse(await ctx.runQuery(internal.listen.workOf, a)) as Parameters<Hear>[0];
      await listenTo({ cloud, books: { ...all, take: (x) => { keys.add(x.key); return all.take(x); } }, turn, ...a, base: process.env.GOOGLE_AI_BASE_URL }, run, filesOf(cloud, a.uuid, a.lease), stop.signal, (what) => { said = what; });
      over = { keys: [...keys] };
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      if (!stop.signal.aborted && !(e instanceof CloudError && e.code === "lost_lease")) over = e instanceof ClaudeError ? { why, ...(e.needs ? { needs: e.needs } : {}), ...(e.busy ? { busy: true } : {}) } : { why, ...(e instanceof OwnFault ? { ours: true } : {}) };
    } finally { clearInterval(clock); }
    await steady(() => ctx.runMutation(internal.listen.ended, { ...a, ...(over ? { over } : {}) }));
    return null;
  },
});
