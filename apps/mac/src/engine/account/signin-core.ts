import { randomBytes, sha256, toBase64Url } from "../sync/team-core";
import type { AuthService, Redeemed } from "./convex";

// Google sign-in for the Mac app (apps/auth/README.md, "Sign-in flow"):
// 1. a loopback server on 127.0.0.1 at a random port;
// 2. the browser opens <auth>/google/start with that port, a state and a
//    PKCE challenge (base64url SHA-256 of a verifier only this Mac knows);
// 3. after Google, the browser comes back to /climbos/google?state&ticket
//    (or &error=), checked against the state;
// 4. the ticket and verifier are redeemed for a session (POST /session/redeem),
//    and the browser is answered with a page that says how it went.
// No Node APIs: the loopback listener and the browser are injected (node:http
// and `open` in the Node engine, google-signin.ts; the shell's Rust listener
// and the opener plugin in the background window, src/window/account.ts).

export const SIGN_IN_TIMEOUT_MS = 5 * 60_000;

export type SignInResult = Redeemed;

/** One answer to the browser: status and an HTML page. */
export type LoopbackAnswer = { status: number; html: string };

/** Listens on 127.0.0.1 at a random port; each GET is passed to `onRequest`. */
export type LoopbackListen = (onRequest: (method: string, path: string, query: URLSearchParams) => Promise<LoopbackAnswer>) => Promise<{ port: number; close: () => Promise<void> }>;

export type SignInOptions = {
  service: AuthService;
  deviceId: string;
  deviceName: string;
  listen: LoopbackListen;
  /** Opens a URL in the default browser. */
  openBrowser: (url: string) => Promise<void>;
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

/** A PKCE verifier (43 base64url characters from 32 random bytes) and its S256 challenge. */
export async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = toBase64Url(randomBytes(32));
  return { verifier, challenge: toBase64Url(await sha256(verifier)) };
}

/** A state value the service accepts (16–128 of [A-Za-z0-9_-]). */
export const newState = () => toBase64Url(randomBytes(24));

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
  const { verifier, challenge } = await pkce();
  const state = newState();
  const timeoutMs = opts.timeoutMs ?? SIGN_IN_TIMEOUT_MS;
  const progress = opts.onProgress ?? (() => {});
  if (opts.signal?.aborted) throw new SignInError("cancelled", "Sign-in was cancelled.");

  let settle!: { resolve: (r: SignInResult) => void; reject: (e: unknown) => void };
  const done = new Promise<SignInResult>((resolve, reject) => (settle = { resolve, reject }));
  // Awaited below; this only stops an early rejection (cancelled while the browser opens) being reported as unhandled.
  done.catch(() => {});
  let handled = false;

  async function onRequest(method: string, pathname: string, query: URLSearchParams): Promise<LoopbackAnswer> {
    if (method !== "GET" || pathname !== "/climbos/google") return { status: 404, html: "Not found" };
    // Only the browser that left with our state may finish this sign-in.
    if (query.get("state") !== state) {
      if (!handled) {
        handled = true;
        settle.reject(new SignInError("state", "The browser came back from a different sign-in. Try again."));
      }
      return answer(400, "This sign-in doesn't match", "Go back to climbOS and choose Sign in with Google again.");
    }
    if (handled) return answer(409, "This sign-in has already finished", "You can close this tab and go back to climbOS.");
    handled = true;
    const error = query.get("error");
    const ticket = query.get("ticket");
    if (error || !ticket) {
      const e = GOOGLE_ERRORS[error ?? ""] ?? GOOGLE_ERRORS.google!;
      settle.reject(new SignInError(e.reason, e.message));
      return answer(200, e.reason === "cancelled" ? "Sign-in cancelled" : "Sign-in didn't work", `${e.message} You can go back to climbOS.`);
    }
    progress("Checking your invite");
    try {
      const r = await opts.service.redeem({ ticket, verifier, deviceId: opts.deviceId, deviceName: opts.deviceName });
      settle.resolve(r);
      if (r.status === "ok") return answer(200, "You're signed in", "You can go back to climbOS.");
      if (r.status === "not_invited") return answer(403, "You need an invite to sign in", `Ask your climbOS admin to invite ${r.email}.`);
      return answer(400, "This sign-in has expired", "Go back to climbOS and choose Sign in with Google again.");
    } catch (e) {
      settle.reject(e);
      return answer(502, "climbOS couldn't finish signing you in", "Go back to climbOS and try again.");
    }
  }

  const server = await opts.listen(onRequest);
  const port = server.port;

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
      await opts.openBrowser(start.toString());
    } catch {
      throw new SignInError("browser", "climbOS couldn't open your browser. Check that a default browser is set, then try again.");
    }
    progress("Waiting for Google in your browser…");
    return await done;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onAbort);
    // Let the answer page finish sending, then stop listening.
    await server.close();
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

function answer(status: number, title: string, text: string): LoopbackAnswer {
  return { status, html: answerPage(title, text) };
}
