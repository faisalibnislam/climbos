// Desktop twin of manual-run-actions.ts (docs/stage4-conversion.md, "Actions"):
// both actions only call RPCs with the signed-in person's client, and the work
// goes to the background job queue the engine's worker runs, so the originals
// run in the window as they are.
export const DESKTOP_AS_IS = ["startManualRun", "cancelManualRun"] as const;
