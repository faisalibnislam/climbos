import { invoke } from "@tauri-apps/api/core";
import { runWindowBench } from "./bench-window";
import { serveBridge } from "./bridge";
import { serveDataApi } from "./data-api";
import { observeStartupSteps } from "../engine/startup-steps";
import { startRuntime, type Runtime } from "./runtime";
import { shell } from "./shell";

// The hidden background window (src-tauri/src/background.rs opens it with
// CLIMBOS_RUNTIME=window, or CLIMBOS_PGLITE_BENCH for the benchmark).

// Nobody sees this window's console: it goes to the app's log (stderr) too.
for (const level of ["log", "warn", "error"] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => {
    original(...args);
    const line = args.map((a) => (a instanceof Error ? `${a.message}\n${a.stack ?? ""}` : typeof a === "string" ? a : JSON.stringify(a))).join(" ");
    void invoke("bg_log", { level, line }).catch(() => {});
  };
}
window.addEventListener("error", (e) => console.error(`uncaught: ${e.message} at ${e.filename}:${e.lineno}`));
window.addEventListener("unhandledrejection", (e) => console.error(`unhandled rejection: ${e.reason instanceof Error ? `${e.reason.message}\n${e.reason.stack ?? ""}` : String(e.reason)}`));
console.log("background window loaded");

const out = document.getElementById("status")!;
const show = (s: string) => {
  out.textContent = s;
};

async function main() {
  const config = await shell.config();
  console.log(`background window mode ${config.mode}`);
  if (config.mode === "bench") {
    await runWindowBench(show, config.bench);
    return;
  }
  if (config.mode !== "window") return;
  let launch: Record<string, unknown> = { step: "starting", detail: "Starting climbOS" };
  let runtime: Runtime | null = null;
  const notify = (topic: string, payload: Record<string, unknown>) => void shell.bridgeEvent({ topic, ...payload }).catch(() => {});
  // The startup view (GET /__climbos/startup, answered by the shell: src-tauri/src/api/startup.rs) shows this window's steps.
  observeStartupSteps((e) => notify("startup_step", e));
  const ready = startRuntime(config, {
    launch: (p) => {
      launch = p;
      show(`${p.step}: ${p.detail ?? ""}`);
      notify("launch", p);
    },
    sync: (state) => notify("sync", { state }),
    user: (user) => notify("user", { user }),
    lease: (held) => notify("lease", { held }),
  });
  // climbOS quitting (lib.rs, ExitRequested): close the database cleanly, so the next launch has no log to replay and
  // the table statistics the vacuum relies on survive. The shell waits for bg_db_closed (at most a few seconds).
  let closing: Promise<void> | null = null;
  void shell.on("climbos://quit", () => {
    closing ??= (async () => {
      try {
        if (runtime) await runtime.stop();
      } catch (e) {
        console.error(`closing the database: ${e instanceof Error ? e.message : String(e)}`);
      }
      console.log(runtime ? "database closed" : "quit before the database opened");
      await invoke("bg_db_closed").catch(() => {});
    })();
  });
  // Answer the engine at once (with launch progress) while the database opens.
  await serveBridge(ready, { status: () => ({ launch, user: null, team: null }) });
  await serveDataApi(() => runtime?.gateway ?? null, () => runtime?.personCaller() ?? { role: "anon", claims: { role: "anon" } });
  try {
    runtime = await ready;
    notify("runtime", { ready: true });
    show(`ready: ${JSON.stringify(runtime.status().launch)}`);
  } catch (e) {
    const message = `climbOS couldn't start: ${e instanceof Error ? e.message : String(e)}`;
    console.error(message, e);
    show(message);
    notify("error", { message });
  }
}

void main().catch((e: unknown) => {
  console.error(e);
  show(String(e));
});
