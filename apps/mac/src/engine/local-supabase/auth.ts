import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { LocalAuthCore, type KeyStore } from "./auth-core";
import type { LocalPg } from "./pg-core";

// The local stand-in for Supabase Auth (auth-core.ts), with its signing key in
// a file in the data folder, as the Node engine keeps it.

export { sessionCookie, type KeyStore, type LocalUser, type Session } from "./auth-core";

export const fileKeyStore = (keyFile: string): KeyStore => ({
  read: async () => (existsSync(keyFile) ? readFileSync(keyFile, "utf8") : null),
  write: async (json) => writeFileSync(keyFile, json, { mode: 0o600 }),
});

export class LocalAuth extends LocalAuthCore {
  /** Loads the signing key from `keyFile`, creating it on first run. */
  static async open(pg: LocalPg, keyFile: string, issuer: string): Promise<LocalAuth> {
    return (await LocalAuthCore.openWith(pg, fileKeyStore(keyFile), issuer)) as LocalAuth;
  }
}
