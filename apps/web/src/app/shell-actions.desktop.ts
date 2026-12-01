// Desktop twin of shell-actions.ts (docs/stage4-conversion.md, "Actions").
// recordWorkspaceVisit only calls two RPCs as the signed-in person, so the original runs in the window as is.
export const DESKTOP_AS_IS = ["recordWorkspaceVisit"] as const;
