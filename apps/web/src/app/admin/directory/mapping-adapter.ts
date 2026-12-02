import type { DirectoryMapping } from "@climbos/leads/directory";
import { mappingTargetOptions, suggestMapping, type MappingSuggestion } from "@climbos/leads/directory-fields";
import type { SelectOption } from "@/components/ui";

// The one place the import dialog's "Check columns" step gets its mapping targets and its pre-filled
// choices from: the shared Directory field catalogue and suggestMapping() (packages/leads/src/directory-fields),
// which read the headers and the first rows (Job start date, Geo location, Seniority and Department values
// included). Nothing is listed here.

/** The "Use as" choices: every catalogue field, then Keep as extra and Leave out. */
export function directoryTargetOptions(): SelectOption[] {
  return mappingTargetOptions().map((o) => ({ value: o.value, label: o.label }));
}

/** The pre-filled mapping for a file's headers and first rows. */
export function suggestDirectoryMapping(headers: string[], sampleRows: string[][]): DirectoryMapping {
  return suggestMapping(headers, sampleRows).mapping;
}

/** Per column, why it was suggested ("From the header", "From the values: 9 of 10 look like dates"), for a hint. */
export function directoryMappingReasons(headers: string[], sampleRows: string[][]): MappingSuggestion[] {
  return suggestMapping(headers, sampleRows).suggestions;
}
