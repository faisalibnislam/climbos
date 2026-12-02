// Desktop twin of admin-directory-actions.ts (docs/stage4-conversion.md, "Actions").
// Every Directory action calls a database function (or the engine's climbos_directory_* overrides) with
// the person's own session; files go straight to storage with a signed upload link. The originals run as they are.
export const DESKTOP_AS_IS = [
  "createDatasetUpload",
  "startDatasetImport",
  "deleteDataset",
  "eraseDirectoryPerson",
  "startDirectoryEnrich",
  "stopDirectoryJob",
  "retryDirectoryJob",
  "saveDirectorySettings",
] as const;
