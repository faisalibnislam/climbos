import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { AuthService, Redeemed } from "./convex";

// Google sign-in for the Mac app (apps/auth/README.md, "Sign-in flow"):
// 1. a loopback server on 127.0.0.1 at a random port;
// 2. the browser opens <auth>/google/start with that port, a state and a
//    PKCE challenge (base64url SHA-256 of a verifier only this Mac knows);
// 3. after Google, the browser comes back to /climbos/google?state&ticket
//    (or &error=), checked against the state;
// 4. the ticket and verifier are redeemed for a session (POST /session/redeem),
//    and the browser is answered with a page that says how it went.

export const SIGN_IN_TIMEOUT_MS = 5 * 60_000;

export type SignInResult = Redeemed;

export type SignInOptions = {
  service: AuthService;
  deviceId: string;
  deviceName: string;
  /** Opens a URL in the default browser (openInBrowser by default). */
  openBrowser?: (url: string) => Promise<void>;
  /** What's happening, for the launch screen. */
  onProgress?: (detail: string) => void;
  /** Cancels the sign-in (the person chose Cancel, or quit). */
  signal?: AbortSignal;
  timeoutMs?: number;
};

/** Thrown for every way a sign-in stops short of an answer from the service: cancelled, timed out, wrong state, Google's error. */
export class SignInError extends Error {
  constructor(
    readonly reason: "cancelled" | "timeout" | "state" | "google" | "unverified" | "browser",
    message: string,
  ) {
    super(message);
    this.name = "SignInError";
  }
}

const b64url = (buf: Buffer) => buf.toString("base64url");

/** A PKCE verifier (43 base64url characters from 32 random bytes) and its S256 challenge. */
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = b64url(randomBytes(32));
  return { verifier, challenge: b64url(createHash("sha256").update(verifier).digest()) };
}

/** A state value the service accepts (16–128 of [A-Za-z0-9_-]). */
export const newState = () => b64url(randomBytes(24));

/** The command that opens a URL in the default browser: `open` on macOS, `start` on Windows (climbOS ships there later), `xdg-open` elsewhere. */
export function browserCommand(url: string, platform: NodeJS.Platform = process.platform): { cmd: string; args: string[]; verbatim: boolean } {
  if (platform === "darwin") return { cmd: "open", args: [url], verbatim: false };
  // cmd treats & as a command separator; ^ escapes it. The empty "" is start's window title.
  if (platform === "win32") return { cmd: "cmd", args: ["/c", "start", '""', url.replace(/&/g, "^&")], verbatim: true };
  return { cmd: "xdg-open", args: [url], verbatim: false };
}

export function openInBrowser(url: string): Promise<void> {
  const { cmd, args, verbatim } = browserCommand(url);
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: "ignore", windowsVerbatimArguments: verbatim });
    child.once("error", reject);
    child.once("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited with ${code}`))));
  });
}

const GOOGLE_ERRORS: Record<string, { reason: SignInError["reason"]; message: string }> = {
  cancelled: { reason: "cancelled", message: "Sign-in was cancelled in the browser." },
  unverified: { reason: "unverified", message: "Your Google account's email address isn't verified. Verify it with Google, then try again." },
  google: { reason: "google", message: "Google couldn't sign you in. Try again." },
};

/**
 * Runs one Google sign-in from start to finish. Resolves with the service's
 * answer (signed in, not invited, or expired); rejects with SignInError when
 * it never got one, or with the service's own errors (offline, server error).
 */
export async function signInWithGoogle(opts: SignInOptions): Promise<SignInResult> {
  const { verifier, challenge } = pkcePair();
  const state = newState();
  const timeoutMs = opts.timeoutMs ?? SIGN_IN_TIMEOUT_MS;
  const progress = opts.onProgress ?? (() => {});
  if (opts.signal?.aborted) throw new SignInError("cancelled", "Sign-in was cancelled.");

  let settle!: { resolve: (r: SignInResult) => void; reject: (e: unknown) => void };
  const done = new Promise<SignInResult>((resolve, reject) => (settle = { resolve, reject }));
  // Awaited below; this only stops an early rejection (cancelled while the browser opens) being reported as unhandled.
  done.catch(() => {});
  let handled = false;

  const server = createServer((req, res) => void onRequest(req, res));
  async function onRequest(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method !== "GET" || url.pathname !== "/climbos/google") {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found");
      return;
    }
    // Only the browser that left with our state may finish this sign-in.
    if (url.searchParams.get("state") !== state) {
      answer(res, 400, "This sign-in doesn't match", "Go back to climbOS and choose Sign in with Google again.");
      if (!handled) {
        handled = true;
        settle.reject(new SignInError("state", "The browser came back from a different sign-in. Try again."));
      }
      return;
    }
    if (handled) {
      answer(res, 409, "This sign-in has already finished", "You can close this tab and go back to climbOS.");
      return;
    }
    handled = true;
    const error = url.searchParams.get("error");
    const ticket = url.searchParams.get("ticket");
    if (error || !ticket) {
      const e = GOOGLE_ERRORS[error ?? ""] ?? GOOGLE_ERRORS.google!;
      answer(res, 200, e.reason === "cancelled" ? "Sign-in cancelled" : "Sign-in didn't work", `${e.message} You can go back to climbOS.`);
      settle.reject(new SignInError(e.reason, e.message));
      return;
    }
    progress("Checking your invite");
    try {
      const r = await opts.service.redeem({ ticket, verifier, deviceId: opts.deviceId, deviceName: opts.deviceName });
      if (r.status === "ok") answer(res, 200, "You're signed in", "You can go back to climbOS.");
      else if (r.status === "not_invited") answer(res, 403, "You need an invite to sign in", `Ask your climbOS admin to invite ${r.email}.`);
      else answer(res, 400, "This sign-in has expired", "Go back to climbOS and choose Sign in with Google again.");
      settle.resolve(r);
    } catch (e) {
      answer(res, 502, "climbOS couldn't finish signing you in", "Go back to climbOS and try again.");
      settle.reject(e);
    }
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const port = (server.address() as AddressInfo).port;

  const timer = setTimeout(() => {
    handled = true;
    settle.reject(new SignInError("timeout", "Sign-in timed out after 5 minutes. Choose Sign in with Google to try again."));
  }, timeoutMs);
  const onAbort = () => {
    handled = true;
    settle.reject(new SignInError("cancelled", "Sign-in was cancelled."));
  };
  opts.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    const start = new URL(`${opts.service.baseUrl}/google/start`);
    start.search = new URLSearchParams({ port: String(port), state, challenge }).toString();
    progress("Opening Google in your browser");
    try {
      await (opts.openBrowser ?? openInBrowser)(start.toString());
    } catch {
      throw new SignInError("browser", "climbOS couldn't open your browser. Check that a default browser is set, then try again.");
    }
    progress("Waiting for Google in your browser…");
    return await done;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onAbort);
    // Let the answer page finish sending, then stop listening.
    server.closeIdleConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/**
 * The page the browser shows after Google: climbOS's own look (DESIGN.md
 * colours, 12px corners at most, one line under the title), light and dark.
 */
export function answerPage(title: string, text: string): string {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · climbOS</title>
<style>
:root{color-scheme:light dark;--bg:#f2f2f0;--card:#fff;--line:rgb(22 24 21/.1);--fg:rgb(22 24 21/.92);--fg2:rgb(22 24 21/.64);--pine:#2f5d3a}
@media (prefers-color-scheme:dark){:root{--bg:#161815;--card:#1e211d;--line:rgb(255 255 255/.1);--fg:rgb(255 255 255/.92);--fg2:rgb(255 255 255/.64);--pine:#8fbf8a}}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:var(--bg);font:14px/20px -apple-system,system-ui,"Inter",sans-serif;color:var(--fg)}
.c{width:min(360px,calc(100vw - 32px));box-sizing:border-box;padding:24px;border:1px solid var(--line);border-radius:12px;background:var(--card)}
.b{font-weight:600;font-size:12px;letter-spacing:.02em;color:var(--pine)}
h1{margin:8px 0 0;font-size:18px;line-height:24px;font-weight:600}
p{margin:4px 0 0;color:var(--fg2)}
</style>
<div class="c"><div class="b">climbOS</div><h1>${esc(title)}</h1><p>${esc(text)}</p></div></html>`;
}

function answer(res: ServerResponse, status: number, title: string, text: string) {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", connection: "close" });
  res.end(answerPage(title, text));
}
