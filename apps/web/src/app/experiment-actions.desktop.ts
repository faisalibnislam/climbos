// Desktop twin of experiment-actions.ts (docs/stage4-conversion.md, "Actions").
// Planning, results (typed or a CSV file read in the window) and stopping
// only use the signed-in person's client, so they run as they are.
export const DESKTOP_AS_IS = ["createExperiment", "requestExperimentStart", "deleteDraftExperiment", "recordResults", "importResultsCsv", "stopExperiment"] as const;
