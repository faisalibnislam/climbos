// Desktop twin of outreach-deliverability-actions.ts (docs/stage4-conversion.md, "Actions").
// Both checks are queued by RPCs (DNS lookups and the placement test run in
// the engine's worker), so the original code runs in the window.
export const DESKTOP_AS_IS = ["runDomainChecks", "runPlacementTest", "saveTrackingHost"] as const;
