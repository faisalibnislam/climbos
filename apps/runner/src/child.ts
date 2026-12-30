// One test, or one read of a website, in a process of its own. The runner starts it (crew.ts, reads.ts) and hands it its work in a message, never on the command line. It ends with it.
import { writeFileSync } from "node:fs";
import { cloud } from "@climbos/cloud/client";
import { ClaudeError, type Brain, type Reply } from "@climbos/engine";
import { carryOn, startErrors } from "@climbos/errors/node";
import { borrow, type FromTest, type Order, type Reading, type ToTest } from "./apart.ts";
import { LookError, Looks } from "./look.ts";
import { startProxy } from "./net.ts";
import { signerFrom } from "./sign.ts";
import { Worker } from "./worker.ts";

// A terminal tells every process at once to stop. This one hears it from the runner, which waits until the test is handed over.
for (const s of ["SIGTERM", "SIGINT"] as const) process.on(s, () => {});
// When the machine has no memory left, Linux ends a test before it ends the runner. There is no such file on a Mac.
try { writeFileSync("/proc/self/oom_score_adj", "500"); } catch { /* the runner goes on as well as it can */ }

// Its secrets come first. Without a runner to give them there is nothing to do.
const alone = () => process.exit(0);
process.once("disconnect", alone);
Object.assign(process.env, await new Promise<Record<string, string>>((go) => process.once("message", (m: ToTest) => go("know" in m ? m.know : {}))));
process.off("disconnect", alone);
carryOn();
startErrors({ app: "runner" }); // off until SENTRY_DSN is set

/** Signs the visits. Made here once, and then the key is out of reach of whatever this process starts: a browser is never given it either (browserEnv). */
const signer = signerFrom(process.env);
delete process.env.WEB_BOT_AUTH_KEY;

const say = (m: FromTest) => new Promise<void>((go) => { if (process.connected) process.send!(m, undefined, undefined, () => go()); else go(); });
const heard = borrow((m) => void say(m));
let playing: Promise<Worker> | null = null;

async function play({ test, parallel, handOver, reach }: Order) {
  const c = cloud("runner", process.env.CLOUD_URL!, process.env.RUNNER_SECRET!), proxy = await startProxy(reach);
  const worker = new Worker({ cloud: c, gateway: { cloud: c, key: process.env.ANTHROPIC_API_KEY, baseURL: process.env.ANTHROPIC_BASE_URL }, proxy, reach, signer, atOnce: 1, parallel, handOver });
  void worker.play(test).then(async () => {
    await say({ over: true });
    await proxy.close();
    // Nothing holds the process now but calls to the cloud that are still on their way, such as what the last answer cost. It ends by itself after them.
    if (process.connected) process.disconnect();
  });
  return worker;
}
/** Asks Claude by way of the runner, for the guide of a walk. This process has no key and never learns who pays. */
const thinking = new Map<number, (reply: Reply | null) => void>();
let thoughts = 0;
const brain: Brain = { async send(request, signal) {
  signal.throwIfAborted();
  const think = ++thoughts, reply = await new Promise<Reply | null>((yes, no) => {
    const stop = () => { thinking.delete(think); no(signal.reason as Error); };
    signal.addEventListener("abort", stop, { once: true });
    thinking.set(think, (r) => { signal.removeEventListener("abort", stop); thinking.delete(think); yes(r); });
    void say({ think, request });
  });
  if (!reply) throw new ClaudeError("Claude couldn’t be asked.");
  return reply;
} };
/** The most one read may hand over, in letters. Five screens, seven more pages and all their words are about 5 million, and the twelve steps of a walk about 3. */
const MOST_READ = 40_000_000;
async function read(order: Reading) {
  const { reach, longest, keys } = order;
  const looks = new Looks(await startProxy(reach), { reach, longest, signer, pass: async (_, host) => keys.find(([asked]) => asked === host)?.[1] ?? null });
  const got = await (order.way === "walk" ? looks.walk(...order.of, brain) : (looks[order.way] as (...of: unknown[]) => Promise<unknown>)(...order.of)).then((read): FromTest => {
    if (JSON.stringify(read).length > MOST_READ) throw new Error("A page gave too much to hand over");
    return { read };
  }).catch((e: unknown): FromTest => {
    if (e instanceof LookError) return { why: { code: e.code, message: e.message } };
    // What went wrong at Claude the runner says itself.
    if (!(e instanceof ClaudeError)) console.error("look", e instanceof Error ? e.message : e);
    return { why: null };
  });
  await say(got);
  process.exit(0);
}
let reading = false;
const stop = async () => { await (await playing)?.stop(); };
process.on("message", (m: ToTest) => {
  // A test that can't even begin ends the process, and the runner says so.
  if ("play" in m) { playing = play(m.play); playing.catch((e: unknown) => { console.error("test", m.play.test.uuid, e instanceof Error ? e.message : e); process.exit(1); }); }
  else if ("read" in m) { reading = true; read(m.read).catch((e: unknown) => { console.error("look", e instanceof Error ? e.message : e); process.exit(1); }); }
  else if ("stop" in m) void stop();
  else if ("got" in m) heard(m);
  else if ("thought" in m) thinking.get(m.thought)?.(m.reply);
});
// The runner itself is gone, so nobody lends anything any more: the test goes back to the cloud. What is read is of no use to anyone then.
process.on("disconnect", () => { if (reading) process.exit(0); void stop(); });
void say({ ready: true });
setInterval(() => void say({ alive: true }), 10_000).unref();
