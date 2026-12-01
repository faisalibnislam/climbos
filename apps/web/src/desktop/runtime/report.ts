// Errors in the desktop window go to the engine's log as well as the console
// (stage 5): nobody sees the window's console, and the release and
// click-through checks (apps/mac/scripts/click-through.mjs) read the app's log.
// What's sent is the message only, scrubbed like error reports
// (lib/error-tracking.ts), at most 30 a minute, to POST /__climbos/client-log.
import { scrubText } from "@/lib/error-tracking";

const MAX_PER_MINUTE = 30;
let sent: number[] = [];

const text = (a: unknown): string => {
  if (a instanceof Error) return `${a.name}: ${a.message}`;
  if (typeof a === "string") return a;
  try {
    return JSON.stringify(a);
  } catch {
    return String(a);
  }
};

/** The router's notFound() and redirect() signals travel as thrown objects; they aren't errors. */
const routerSignal = (a: unknown) => typeof a === "object" && a !== null && ((a as { isNotFound?: unknown }).isNotFound === true || (a as { isRedirect?: unknown }).isRedirect === true);

export function reportToEngine(level: "error" | "warn", args: unknown[]): void {
  if (args.some(routerSignal)) return;
  const now = Date.now();
  sent = sent.filter((t) => now - t < 60_000);
  if (sent.length >= MAX_PER_MINUTE) return;
  sent.push(now);
  const message = scrubText(args.map(text).join(" ")).slice(0, 1000);
  const body = JSON.stringify({ level, message, path: location.pathname });
  void fetch("/__climbos/client-log", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body, keepalive: true }).catch(() => {});
}

/** Sends console.error, console.warn with "[climbOS]" and uncaught errors to the engine's log. Call once. */
export function installErrorReports(): void {
  const error = console.error.bind(console);
  const warn = console.warn.bind(console);
  console.error = (...args: unknown[]) => {
    error(...args);
    reportToEngine("error", args);
  };
  console.warn = (...args: unknown[]) => {
    warn(...args);
    if (typeof args[0] === "string" && args[0].startsWith("[climbOS]")) reportToEngine("warn", args);
  };
  window.addEventListener("error", (e) => reportToEngine("error", [`uncaught: ${e.message}`]));
  window.addEventListener("unhandledrejection", (e) => reportToEngine("error", ["unhandled rejection:", e.reason]));
}
