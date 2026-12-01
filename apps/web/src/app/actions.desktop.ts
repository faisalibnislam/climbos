// Desktop twin of actions.ts (docs/stage4-conversion.md, "Actions").
// Approvals (decide, remind) and the business profile and sender details
// saves only use the signed-in person's client and RPCs, so they run as they
// are; expiring the public landing page cache becomes a data refresh here.
// createWorkspace makes its slug suffix with node:crypto and stays
// unconverted until onboarding moves.
export const DESKTOP_AS_IS = ["decideApproval", "remindApprovers", "saveSenderDetails", "saveBusinessField"] as const;
