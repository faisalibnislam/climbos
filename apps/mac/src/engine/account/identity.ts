import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import type { Role } from "./convex";

// Who is signed in on this computer: <data dir>/identity.json, readable only
// by this user (0600 where the system supports it; Windows ignores it). `session` is the sign-in service's bearer token;
// it is never logged or sent anywhere but the service.

export type Identity = { email: string; name: string | null; role: Role; session: string; signedInAt: string };

export function loadIdentity(file: string): Identity | null {
  if (!existsSync(file)) return null;
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as Partial<Identity>;
    if (typeof v.email !== "string" || typeof v.session !== "string" || !v.role) return null;
    return { email: v.email, name: v.name ?? null, role: v.role, session: v.session, signedInAt: v.signedInAt ?? new Date().toISOString() };
  } catch {
    return null;
  }
}

/** Written to a temporary file first, so a crash never leaves half an identity. */
export function saveIdentity(file: string, identity: Identity): void {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(identity), { mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {
    // Not supported (Windows): the user's profile folder already keeps it private.
  }
  renameSync(tmp, file);
}

export function deleteIdentity(file: string): void {
  rmSync(file, { force: true });
}
