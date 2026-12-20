// Everything a local climbOS needs besides Convex and the web app: the practice website, stand-ins for Claude and the email checkers, and the runner.
// Start it with `pnpm --filter @climbos/runner stack`. No real Claude request is made, and no real mail server is asked.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { fakeMail } from "./mail.ts";
import { fakeClaude, server, site } from "./site.ts";

const web = await server((r) => ({ ...site(r), wait: 60 }), 4170), claude = fakeClaude(), ai = await server((r) => ({ ...claude(r), wait: 900 }), 4171), mail = await fakeMail({ port: 4172, wait: 400 });
console.log(`Practice website: ${web.base}`);
const runner = spawn(process.execPath, ["--import", "tsx", fileURLToPath(new URL("../src/server.ts", import.meta.url))], {
  stdio: "inherit", env: { ...process.env, ALLOW_PRIVATE: "for-tests-only", ANTHROPIC_API_KEY: "good-key", ANTHROPIC_BASE_URL: ai.base, REACHER_URL: mail.base, REACHER_SECRET: "local", MILLIONVERIFIER_URL: mail.base, MILLIONVERIFIER_KEY: "local", PORT: process.env.PORT ?? "8090" },
});
runner.on("exit", (code) => process.exit(code ?? 0));
for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => runner.kill(s));
