// Desktop twin of profile-actions.ts (docs/stage4-conversion.md, "Actions"): both
// use only the signed-in person's client and RPCs (row-level security is the
// guard), and Refresh profile queues the job the engine's worker runs, so they run as they are.
export const DESKTOP_AS_IS = ["refreshProfile", "cancelProfile"] as const;
