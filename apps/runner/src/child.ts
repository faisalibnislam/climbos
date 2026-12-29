// One test, in a process of its own. The runner starts it (crew.ts) and hands it the test in a message, never on the command line. It ends with its test.
import { writeFileSync } from "node:fs";
import { cloud } from "@climbos/cloud/client";
import { carryOn, startErrors } from "@climbos/errors/node";
import { borrow, type FromTest, type Order, type ToTest } from "./apart.ts";
import { startProxy } from "./net.ts";
import { Worker } from "./worker.ts";

carryOn();
startErrors({ app: "runner" }); // off until SENTRY_DSN is set
// A terminal tells every process at once to stop. This one hears it from the runner, which waits until the test is handed over.
for (const s of ["SIGTERM", "SIGINT"] as const) process.on(s, () => {});
// When the machine has no memory left, Linux ends a test before it ends the runner. There is no such file on a Mac.
try { writeFileSync("/proc/self/oom_score_adj", "500"); } catch { /* the runner goes on as well as it can */ }

const say = (m: FromTest) => new Promise<void>((go) => { if (process.connected) process.send!(m, undefined, undefined, () => go()); else go(); });
const heard = borrow((m) => void say(m));
let playing: Promise<Worker> | null = null;

async function play({ test, parallel, handOver, reach }: Order) {
  const c = cloud("runner", process.env.CLOUD_URL!, process.env.RUNNER_SECRET!), proxy = await startProxy(reach);
  const worker = new Worker({ cloud: c, gateway: { cloud: c, key: process.env.ANTHROPIC_API_KEY, baseURL: process.env.ANTHROPIC_BASE_URL }, proxy, reach, atOnce: 1, parallel, handOver });
  void worker.play(test).then(async () => {
    await say({ over: true });
    await proxy.close();
    // Nothing holds the process now but calls to the cloud that are still on their way, such as what the last answer cost. It ends by itself after them.
    if (process.connected) process.disconnect();
  });
  return worker;
}
const stop = async () => { await (await playing)?.stop(); };
process.on("message", (m: ToTest) => {
  // A test that can't even begin ends the process, and the runner says so.
  if ("play" in m) { playing = play(m.play); playing.catch((e: unknown) => { console.error("test", m.play.test.uuid, e instanceof Error ? e.message : e); process.exit(1); }); }
  else if ("stop" in m) void stop();
  else heard(m);
});
// The runner itself is gone, so nobody lends anything any more: the test goes back to the cloud.
process.on("disconnect", () => void stop());
void say({ ready: true });
setInterval(() => void say({ alive: true }), 10_000).unref();
