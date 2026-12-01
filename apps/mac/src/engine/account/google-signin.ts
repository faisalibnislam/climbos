import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { signInWithGoogle as signInCore, type LoopbackListen, type SignInOptions, type SignInResult } from "./signin-core";

// Google sign-in in the Node engine: signin-core.ts with the loopback listener
// on node:http and the browser opened with `open` (macOS), `start` (Windows)
// or `xdg-open`.

export { answerPage, newState, SIGN_IN_TIMEOUT_MS, SignInError, type SignInResult } from "./signin-core";

const b64url = (buf: Buffer) => buf.toString("base64url");

/** A PKCE verifier (43 base64url characters from 32 random bytes) and its S256 challenge. */
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = b64url(randomBytes(32));
  return { verifier, challenge: b64url(createHash("sha256").update(verifier).digest()) };
}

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

/** The loopback listener on node:http (127.0.0.1, a random port). */
export const nodeLoopback: LoopbackListen = async (onRequest) => {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    void onRequest(req.method ?? "GET", url.pathname, url.searchParams).then(
      (a) => res.writeHead(a.status, { "content-type": a.status === 404 ? "text/plain; charset=utf-8" : "text/html; charset=utf-8", "cache-control": "no-store", connection: "close" }).end(a.html),
      () => res.writeHead(500).end(),
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  return {
    port: (server.address() as AddressInfo).port,
    close: async () => {
      server.closeIdleConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
};

/**
 * Runs one Google sign-in from start to finish. Resolves with the service's
 * answer (signed in, not invited, or expired); rejects with SignInError when
 * it never got one, or with the service's own errors (offline, server error).
 */
export function signInWithGoogle(opts: Omit<SignInOptions, "listen" | "openBrowser"> & { openBrowser?: (url: string) => Promise<void> }): Promise<SignInResult> {
  return signInCore({ ...opts, listen: nodeLoopback, openBrowser: opts.openBrowser ?? openInBrowser });
}
