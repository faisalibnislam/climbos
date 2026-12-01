// Desktop twin of content-actions.ts (docs/stage4-conversion.md, "Actions").
// The content calendar's actions only use the signed-in person's client and
// storage (row-level security guards each write), so they run as they are.
export const DESKTOP_AS_IS = ["createContent", "createIdeaFromPlanItem", "saveContent", "setContentStatus", "deleteContent"] as const;
