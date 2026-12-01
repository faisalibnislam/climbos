import { AccountCore, type AccountCoreDeps } from "./account-core";
import { signInWithGoogle } from "./google-signin";
import { deleteIdentity, loadIdentity, saveIdentity } from "./identity";

// The Node engine's sign-in (account-core.ts) with identity.json on disk and
// the loopback listener on node:http (google-signin.ts).

export { CHECK_EVERY_MS, SIGNED_OUT_NOTICE, type IdentityStore } from "./account-core";

export type AccountDeps = Omit<AccountCoreDeps, "identity" | "signIn"> & {
  identityFile: string;
  openBrowser?: (url: string) => Promise<void>;
};

export class Account extends AccountCore {
  constructor(deps: AccountDeps) {
    const { identityFile, openBrowser: _browser, ...rest } = deps;
    super({
      ...rest,
      // Read at call time, so a caller (or a test) can swap it after construction.
      showSignIn: () => deps.showSignIn(),
      identity: { load: () => loadIdentity(identityFile), save: (id) => saveIdentity(identityFile, id), remove: () => deleteIdentity(identityFile) },
      // Read when signing in (tests swap the browser between runs).
      signIn: (opts) => signInWithGoogle({ ...opts, ...(deps.openBrowser ? { openBrowser: deps.openBrowser } : {}) }),
    });
  }
}
