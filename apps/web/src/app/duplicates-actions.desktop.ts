// Desktop twin of duplicates-actions.ts (docs/stage4-conversion.md, "Actions").
// Merging and dismissing are database functions the signed-in person calls: they run as is.
export const DESKTOP_AS_IS = ["mergeDuplicates", "dismissDuplicates"] as const;
