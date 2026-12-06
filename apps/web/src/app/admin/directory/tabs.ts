// Admin › Directory's tabs (owner's decision 2026-12-02): the tab is in the address (?tab=), and the
// anchors of the old one-page layout (#datasets, #duplicates, …) open the tab that now holds them.

export type DirectoryTab = "overview" | "import" | "cleanup" | "duplicates" | "export" | "settings";

const ALL: { key: DirectoryTab; label: string; local: boolean }[] = [
  { key: "overview", label: "Overview", local: false },
  { key: "import", label: "Import", local: false },
  // AI clean-up and the merged-record layers (duplicates, merge log) are the Mac app's.
  { key: "cleanup", label: "Clean-up", local: true },
  { key: "duplicates", label: "Duplicates", local: true },
  // Export (owner, 2026-12-06): chosen datasets as one file, written on this Mac.
  { key: "export", label: "Export", local: true },
  { key: "settings", label: "Settings", local: false },
];

export const DIRECTORY_PATH = "/admin/directory";

/** The tabs this build shows. */
export function directoryTabs(local: boolean): { key: DirectoryTab; label: string }[] {
  return ALL.filter((t) => local || !t.local).map(({ key, label }) => ({ key, label }));
}

/** The open tab from ?tab= (anything unknown, or a Mac-only tab on the web, is Overview). */
export function directoryTab(value: string | string[] | undefined, local: boolean): DirectoryTab {
  const v = Array.isArray(value) ? value[0] : value;
  return directoryTabs(local).find((t) => t.key === v)?.key ?? "overview";
}

export function directoryTabHref(tab: DirectoryTab): string {
  return tab === "overview" ? DIRECTORY_PATH : `${DIRECTORY_PATH}?tab=${tab}`;
}

/** Anchors (and section ids) of the old one-page layout, and the tab each one lives in now. */
export const OLD_ANCHORS: Record<string, DirectoryTab> = {
  overview: "overview",
  datasets: "overview",
  dataset: "overview",
  jobs: "overview",
  "recent-jobs": "overview",
  enrich: "overview",
  import: "import",
  upload: "import",
  "upload-a-dataset": "import",
  pdl: "import",
  "people-data-labs": "import",
  cleanup: "cleanup",
  "ai-cleanup": "cleanup",
  "ai-clean-up": "cleanup",
  "ai-cleanup-title": "cleanup",
  review: "cleanup",
  duplicates: "duplicates",
  "possible-duplicates": "duplicates",
  "merge-log": "duplicates",
  "directory-merge-log": "duplicates",
  export: "export",
  settings: "settings",
  trust: "settings",
  "which-source-wins": "settings",
  erase: "settings",
  "erase-a-person": "settings",
};

/** Where an old anchor goes now (null when it isn't one, or its tab isn't in this build). */
export function hrefForOldAnchor(hash: string, local: boolean): string | null {
  const key = decodeURIComponent(hash.replace(/^#/, "")).trim().toLowerCase();
  const tab = OLD_ANCHORS[key];
  if (!tab || !directoryTabs(local).some((t) => t.key === tab)) return null;
  return directoryTabHref(tab);
}
