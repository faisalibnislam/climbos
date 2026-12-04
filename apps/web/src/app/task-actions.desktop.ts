// Desktop twin of task-actions.ts (docs/stage4-conversion.md, "Actions").
// Each action is one database call the signed-in person makes under their own role: they run as is.
export const DESKTOP_AS_IS = ["createTask", "updateTask", "setTaskDone", "deleteTask", "logInteraction", "updateInteraction", "deleteInteraction"] as const;
