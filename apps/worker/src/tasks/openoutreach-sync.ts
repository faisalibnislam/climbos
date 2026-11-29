// openoutreach_sync: the bridge to OpenOutreach (stub; nothing runs yet).
//
// OpenOutreach (https://github.com/eracle/OpenOutreach, Apache-2.0) is a
// Python service for B2B prospecting. It is NOT run inside this worker. The
// plan (docs/Plan.md, module 1) is:
//
// How it would run
// - Its own Fly.io app (say `climbos-openoutreach`), one isolated copy per
//   workspace that turns it on, on Fly's private network only (no public
//   port). This worker calls it at http://<app>.internal:<port> with a shared
//   secret header, like the other private Python tools.
// - Persistent encrypted volume per copy for its own state; deleted or
//   exported with the workspace.
//
// What it needs
// - The owner's LinkedIn session, which the OWNER provides by signing in to
//   LinkedIn themselves inside OpenOutreach's own browser session. climbOS
//   never asks for, stores or types a LinkedIn password, never automates the
//   LinkedIn login, and never scrapes LinkedIn from this worker
//   (packages/leads refuses to fetch social networks). LinkedIn's terms
//   forbid automated access; the owner accepts that risk for their account.
// - Its sending mailbox (SMTP with an app password, stored encrypted) for
//   OpenOutSend, with Resend switched off (Resend bans cold outreach).
// - The ideal-customer description and the BetterContact key if paid
//   lookups are on (charged to the workspace's monthly cap).
//
// What the sync would do
// - Pull qualified prospects, their written fit reasons and reply status
//   from OpenOutreach into companies/contacts with source 'openoutreach',
//   consent 'none' and a legal basis set by country rules; check every
//   address against suppressions before anything is sent.
// - Push the workspace's do-not-contact list to OpenOutreach.
// - Never send: each outbound batch needs an owner's approval in climbOS.
//
// Until the Fly app exists this task records the request as failed with an
// explanation, so nothing pretends to be synced.

import type { Database } from "../db";
import { PermanentError, runRequest, type JobContext } from "./context";

export type OpenOutreachDeps = {
  db: Database;
  /** Private URL of the workspace's OpenOutreach copy; unset until it is deployed. */
  baseUrl?: string;
};

export const OPENOUTREACH_NOT_SET_UP =
  "OpenOutreach isn't set up yet. It will run as a separate private service; the owner signs in to LinkedIn there themselves.";

export function makeOpenOutreachSync(deps: OpenOutreachDeps) {
  return (payload: unknown, ctx: JobContext) =>
    runRequest(deps.db, "openoutreach_sync", payload, ctx, async () => {
      if (!deps.baseUrl) throw new PermanentError(OPENOUTREACH_NOT_SET_UP);
      // The bridge itself isn't written yet: fail clearly rather than half-sync.
      ctx.log.warn("openoutreach_sync called but the bridge isn't written yet");
      throw new PermanentError("The OpenOutreach bridge isn't built yet.");
    });
}
