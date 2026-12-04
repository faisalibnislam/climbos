// Desktop twin of lead-marks-actions.ts (docs/stage4-conversion.md, "Actions").
// Each action is one database function the signed-in person calls under their own role: they run as is.
export const DESKTOP_AS_IS = ["setOwner", "setLeadStatus", "tagRecords", "createTag", "updateTag", "deleteTag"] as const;
