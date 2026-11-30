import { execFile, spawn } from "node:child_process";

// Passwords for live database connections (docs/Plan.md 10.14): kept in the
// operating system's password store, never in the database, files or logs.
// macOS uses the login Keychain through the `security` tool, as generic
// passwords under one service; the password goes in on standard input
// (hex-encoded), so it never shows in the process list. Windows plugs in a
// Credential Manager store behind the same interface later.

export interface SecretStore {
  get(account: string): Promise<string | null>;
  set(account: string, secret: string): Promise<void>;
  delete(account: string): Promise<void>;
}

export const DB_SECRET_SERVICE = "app.climbos.climbOS.db-connections";

const SAFE = /^[A-Za-z0-9._:@-]{1,200}$/;

function securityCli(args: string[], input?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/security", args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
    child.stdin.end(input ?? "");
  });
}

/** The macOS login Keychain, through /usr/bin/security. */
export function macKeychain(service = DB_SECRET_SERVICE): SecretStore {
  const check = (account: string) => {
    if (process.platform !== "darwin") throw new Error("Saving database passwords needs the macOS Keychain.");
    if (!SAFE.test(account)) throw new Error("That connection name can't be used for the Keychain.");
  };
  return {
    async get(account) {
      check(account);
      const r = await securityCli(["find-generic-password", "-s", service, "-a", account, "-w"]);
      if (r.code === 44 || /could not be found/i.test(r.stderr)) return null;
      if (r.code !== 0) throw new Error(`The Keychain didn't give the password (${r.stderr.trim() || `code ${r.code}`}).`);
      const hex = r.stdout.trim();
      if (!/^h(?:[0-9a-f]{2})*$/.test(hex)) throw new Error("The Keychain item for this connection wasn't saved by climbOS. Connect again with the password.");
      return Buffer.from(hex.slice(1), "hex").toString("utf8");
    },
    async set(account, secret) {
      check(account);
      // `security -i` reads its commands from standard input, so the password isn't in the process list. It's
      // stored hex-encoded (plain ASCII, so no quoting can break the command and it reads back unchanged).
      const hex = Buffer.from(secret, "utf8").toString("hex");
      const r = await securityCli(["-i"], `add-generic-password -U -s ${service} -a ${account} -l "climbOS database connection" -w h${hex}\n`);
      if (r.code !== 0 || /error/i.test(r.stderr)) throw new Error(`The Keychain didn't save the password (${r.stderr.trim() || `code ${r.code}`}).`);
    },
    async delete(account) {
      check(account);
      await new Promise<void>((resolve) => execFile("/usr/bin/security", ["delete-generic-password", "-s", service, "-a", account], () => resolve()));
    },
  };
}

/** For tests (and platforms without a store yet): kept in memory only. */
export function memorySecrets(): SecretStore & { all: Map<string, string> } {
  const all = new Map<string, string>();
  return {
    all,
    get: async (a) => all.get(a) ?? null,
    set: async (a, s) => void all.set(a, s),
    delete: async (a) => void all.delete(a),
  };
}

/** The store for this platform. */
export function platformSecrets(): SecretStore {
  return process.platform === "darwin" ? macKeychain() : memorySecrets();
}
