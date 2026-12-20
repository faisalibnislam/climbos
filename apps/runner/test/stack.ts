// Everything a local climbOS needs besides Convex and the web app: the practice website, a stand-in for Claude, and the runner.
// Start it with `pnpm --filter @climbos/runner stack`. No real Claude request is made.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { fakeClaude, server, site } from "./site.ts";

const web = await server((r) => ({ ...site(r), wait: 60 }), 4170), claude = fakeClaude(), ai = await server((r) => ({ ...claude(r), wait: 900 }), 4171);
console.log(`Practice website: ${web.base}`);
const runner = spawn(process.execPath, ["--import", "tsx", fileURLToPath(new URL("../src/server.ts", import.meta.url))], {
  stdio: "inherit", env: { ...process.env, ALLOW_PRIVATE: "for-tests-only", ANTHROPIC_API_KEY: "good-key", ANTHROPIC_BASE_URL: ai.base, PORT: process.env.PORT ?? "8090" },
});
runner.on("exit", (code) => process.exit(code ?? 0));
for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => runner.kill(s));
