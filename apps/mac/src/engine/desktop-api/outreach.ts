// Outreach endpoints for the desktop bundle (docs/stage4-conversion.md,
// "Engine endpoints"), under /__climbos/outreach/. The window can't read
// server settings, so what Outreach › Mailboxes would learn from the server
// comes from here. Sending, scheduling and reading mailboxes are never done
// here: they stay in the job queue (the worker's outreach tasks in the
// engine). Only the person's own Gmail or Outlook is connected here; climbOS
// managed mailboxes are lent by a database function (use_managed_mailboxes).

export type OutreachApiDeps = {
  /** The engine's environment: the interface server gets the same OAuth settings, plus a CONNECTIONS_KEY the engine always sets. */
  env: Record<string, string | undefined>;
  /** Whether "Connect Gmail/Outlook" (Next.js's /api/connections/mailbox routes) is served: the hybrid interface. */
  connectServed: () => boolean;
};

export type ApiAnswer = { status: number; body: unknown };

const set = (v: string | undefined) => Boolean(v?.trim());

/** Which one-click mailbox options the window may show (the server's mailboxOptions() in apps/web/src/lib/outreach-mailbox.ts). */
export function mailboxOptions(deps: OutreachApiDeps): { gmail: boolean; outlook: boolean } {
  if (!deps.connectServed()) return { gmail: false, outlook: false };
  const { env } = deps;
  return {
    gmail: set(env.GOOGLE_CLIENT_ID) && set(env.GOOGLE_CLIENT_SECRET),
    outlook: set(env.MICROSOFT_CLIENT_ID) && set(env.MICROSOFT_CLIENT_SECRET),
  };
}

/** Answers /__climbos/outreach/… for a signed-in caller (localApi checks the session first); null for any other path. */
export async function outreachApi(method: string, path: string, deps: OutreachApiDeps): Promise<ApiAnswer | null> {
  if (!path.startsWith("/__climbos/outreach/")) return null;
  if (method === "GET" && path === "/__climbos/outreach/mailbox-options") return { status: 200, body: mailboxOptions(deps) };
  return { status: 404, body: { message: "Not found." } };
}
