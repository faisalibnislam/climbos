// Desktop twin of company-remove-actions.ts (docs/stage4-conversion.md, "Actions").
// Each action is one database function the signed-in person calls under their own role: they run as is.
export const DESKTOP_AS_IS = ["removeFromCompanies", "removeFromList", "restoreToCompanies", "undoRemoval"] as const;
