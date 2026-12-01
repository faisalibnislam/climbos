// Desktop twin of outreach-mailbox-actions.ts (docs/stage4-conversion.md, "Actions").
// Mailbox settings, warm-up, removal, placement tests and adding climbOS
// managed mailboxes are RPCs under the
// signed-in person's client, so the original code runs in the window. The
// placement test itself is queued; the engine's worker sends and reads it.
export const DESKTOP_AS_IS = ["updateMailbox", "setWarmup", "removeMailbox", "startPlacementTest", "addManagedMailboxes"] as const;
