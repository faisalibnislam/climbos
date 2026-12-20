// Imports as many made-up people as a file may hold, then undoes it, and says how long each part took. Local stack only. Sign in once with test/platform.ts first.
//   STATE=<the kept sign-in> ROWS=50000 node --import tsx test/big-import.ts http://localhost:3107
import { webkit } from "playwright";

const base = process.argv[2] ?? "http://localhost:3107", total = Number(process.env.ROWS ?? 50_000), run = Date.now().toString(36);
if (!/^http:\/\/(localhost|127\.0\.0\.1):/.test(base)) throw new Error("This only runs against this computer.");
const engine = await webkit.launch(), p = await (await engine.newContext({ storageState: process.env.STATE })).newPage();
await p.goto(`${base}/app`);
const rpc = async <T,>(fn: string, args: object) => { const r = await p.evaluate(async ([f, a]) => await (await fetch("/api/rpc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fn: f, args: a }) })).json(), [fn, args] as const) as { value?: T; error?: { message: string } }; if (r.error) throw new Error(`${fn}: ${r.error.message}`); return r.value as T; };
type Import = { status: string; doing: string | null; done: number; counts: Record<string, number>; problem: string | null };
const { team } = await rpc<{ team: string }>("auth.me", {}), from = Date.now(), since = (at: number) => `${((Date.now() - at) / 60_000).toFixed(1)} min`;
const id = await rpc<string>("imports.create", { team, kind: "person", name: `big-${run}.csv`, columns: ["Full Name", "E-mail", "Org", "Job title"], total });
const over = async (what: string, at: number) => { for (let said = 0; ; ) { const m = await rpc<Import>("imports.get", { team, import: id }); if (m.status !== "working") { console.log(`${what}: ${m.status} after ${since(at)} ${JSON.stringify(m.counts)} ${m.problem ?? ""}`); if (m.status === "paused") process.exit(1); return m; } if (Date.now() - said > 60_000) { said = Date.now(); console.log(`${what}: ${m.done} of ${total} after ${since(at)}`); } await new Promise((r) => setTimeout(r, 3000)); } };
for (let n = 0; n < total; n += 500) await rpc("imports.addRows", { team, import: id, from: n, rows: Array.from({ length: Math.min(500, total - n) }, (_, i) => [`Big${n + i} ${run}`, `p${n + i}-${run}@big.test`, `Company ${(n + i) % 2000} ${run}`, "Buyer"]) });
console.log(`loaded after ${since(from)}`);
const { matching } = await rpc<{ matching: (string | null)[] }>("imports.suggest", { team, import: id }); console.log("matched", matching.join(", "));
let at = Date.now(); await rpc("imports.match", { team, import: id, matching }); await over("check", at);
at = Date.now(); await rpc("imports.start", { team, import: id, mode: "fill" }); await over("import", at);
at = Date.now(); await rpc("imports.control", { team, import: id, command: "undo" }); await over("undo", at);
await engine.close();
