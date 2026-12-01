import { openUrl } from "@tauri-apps/plugin-opener";
import { AccountCore, type AccountCoreDeps } from "../engine/account/account-core";
import { parseIdentity } from "../engine/account/identity-core";
import { signInWithGoogle, type LoopbackListen } from "../engine/account/signin-core";
import { shell, type HttpEvent } from "./shell";

// Google sign-in from the background window: the same flow as the Node engine
// (signin-core.ts), with the browser's return caught by the shell's loopback
// listener on 127.0.0.1, the browser opened by the opener plugin, and
// identity.json kept in the same place and format, so the owner stays signed in.

const windowLoopback: LoopbackListen = async (onRequest) => {
  let port = 0;
  const off = await shell.on<HttpEvent>("climbos://loopback", (req) => {
    if (req.port !== port) return;
    const url = new URL(req.path, "http://127.0.0.1");
    void onRequest(req.method, url.pathname, url.searchParams)
      .catch(() => ({ status: 500, html: "" }))
      .then((a) => shell.httpReply(req.id, a.status, a.html, a.status === 404 ? "text/plain; charset=utf-8" : "text/html; charset=utf-8"));
  });
  port = await shell.loopbackStart();
  return {
    port,
    close: async () => {
      // A moment for the answer page to go out.
      await new Promise((r) => setTimeout(r, 200));
      off();
      await shell.loopbackStop(port).catch(() => undefined);
    },
  };
};

/** Reads identity.json first (the account starts from it), then builds the account. */
export async function windowAccount(deps: Omit<AccountCoreDeps, "identity" | "signIn">): Promise<AccountCore> {
  const saved = parseIdentity(await shell.readFile("identity.json"));
  const log = deps.log ?? ((m: string) => console.error(`[account] ${m}`));
  return new AccountCore({
    ...deps,
    identity: {
      load: () => saved,
      save: (id) => void shell.writeFile("identity.json", JSON.stringify(id)).catch((e: unknown) => log(`couldn't save identity.json: ${String(e)}`)),
      remove: () => void shell.removeFile("identity.json").catch((e: unknown) => log(`couldn't remove identity.json: ${String(e)}`)),
    },
    signIn: (opts) => signInWithGoogle({ ...opts, listen: windowLoopback, openBrowser: (url) => openUrl(url) }),
  });
}
