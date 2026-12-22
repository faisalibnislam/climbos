// A connected account for a test, sealed as the real code seals it.
import type { TestConvex } from "convex-test";
import type { Id } from "../convex/_generated/dataModel";
import { boundTo, type Tokens } from "../convex/connections";
import { HOUR, seal } from "../convex/lib";
import { SCOPES, type Provider } from "../convex/providers";
import type schema from "../convex/schema";

export async function seedConnection(t: TestConvex<typeof schema>, a: { team: Id<"teams">; user: Id<"users">; provider: Provider; access?: string; refresh?: string; expiresAt?: number; ended?: "removed" | "refused" | "expired" }): Promise<Id<"connections">> {
  const meta = a.provider === "meta", now = Date.now(), subject = meta ? "1000000001" : "fake-sub", expiresAt = a.expiresAt ?? now + (meta ? 60 * 24 : 1) * HOUR;
  const tokens: Tokens = { access: a.access ?? (meta ? "fake-meta-long" : "fake-access-1"), ...(meta ? {} : { refresh: a.refresh ?? "fake-refresh-1" }), expiresAt };
  const sealed = await seal(JSON.stringify(tokens), boundTo({ team: a.team, provider: a.provider, subject }));
  return await t.run((ctx) => ctx.db.insert("connections", {
    team: a.team, user: a.user, provider: a.provider, subject, label: meta ? "Olive Owner" : "owner@example.test", sealed, scopes: SCOPES[a.provider], connectedAt: now,
    ...(meta ? { endsAt: expiresAt } : {}), ...(a.ended ? { ended: { at: now, why: a.ended } } : {}),
  }));
}
