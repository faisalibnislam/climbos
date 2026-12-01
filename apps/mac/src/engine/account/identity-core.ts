import type { Role } from "./convex";

// identity.json's shape (who is signed in on this computer), shared by the
// Node engine (identity.ts) and the background window, which read and write
// the same file so the owner stays signed in across the move.

export type Identity = { email: string; name: string | null; role: Role; session: string; signedInAt: string };

export function parseIdentity(text: string | null): Identity | null {
  if (!text) return null;
  try {
    const v = JSON.parse(text) as Partial<Identity>;
    if (typeof v.email !== "string" || typeof v.session !== "string" || !v.role) return null;
    return { email: v.email, name: v.name ?? null, role: v.role, session: v.session, signedInAt: v.signedInAt ?? new Date().toISOString() };
  } catch {
    return null;
  }
}
