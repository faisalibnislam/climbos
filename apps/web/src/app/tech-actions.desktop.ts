// Desktop twin of tech-actions.ts (docs/stage4-conversion.md, "Actions"): both
// use only the signed-in person's client and RPCs (row-level security is the
// guard), and Check now queues the job the engine's worker runs, so they run as they are.
export const DESKTOP_AS_IS = ["techNames", "checkInfra"] as const;
