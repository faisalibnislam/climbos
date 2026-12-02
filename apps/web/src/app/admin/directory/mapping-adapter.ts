import { DIRECTORY_FIELDS, DIRECTORY_FIELD_LABELS, guessDirectoryMapping, type DirectoryMapping } from "@climbos/leads/directory";
import type { SelectOption } from "@/components/ui";

// The one place the import dialog's "Check columns" step gets its mapping targets and its pre-filled
// choices from. Both come from the shared Directory field catalogue in @climbos/leads/directory, nothing is
// listed here. When the catalogue's suggest function lands (feat/job-start-date: suggestMapping(headers,
// sampleRows), with Job start date, value mapping and the rest), swap it in below; the dialog doesn't change.

/** The "Use as" choices: every catalogue field, then Keep as extra and Leave out. */
export function directoryTargetOptions(): SelectOption[] {
  return [
    ...DIRECTORY_FIELDS.map((f) => ({ value: f, label: DIRECTORY_FIELD_LABELS[f] })),
    { value: "extra", label: "Keep as extra" },
    { value: "ignore", label: "Leave out" },
  ];
}

/** The pre-filled mapping for a file's headers (and its first rows, for suggesters that read values). */
export function suggestDirectoryMapping(headers: string[], sampleRows: string[][]): DirectoryMapping {
  void sampleRows; // read by suggestMapping once it lands
  return guessDirectoryMapping(headers);
}
