// Bulk actions on a lot of records ask for the count to be typed (docs/ux-audit-1.5.md section 4, idea 9), the
// one guard a quick click can't pass. Actions that can be undone (merges keep a 30-day undo) ask only when they cover
// "all matching" and a large number; actions that can't be undone (deleting datasets) ask whenever there's more than
// one. Small and single actions keep the plain confirmation.

/** Undoable actions on "all matching" ask from this many. */
export const TYPED_COUNT_UNDOABLE = 500;
/** Actions that can't be undone ask from this many. */
export const TYPED_COUNT_FINAL = 2;

/** The count to type (as shown, "1,240"), or null when the plain confirmation is enough. */
export function typedCount(count: number, o: { allMatching: boolean; undoable: boolean }): string | null {
  if (!(count > 0)) return null;
  const ask = o.undoable ? o.allMatching && count >= TYPED_COUNT_UNDOABLE : count >= TYPED_COUNT_FINAL;
  return ask ? count.toLocaleString("en-GB") : null;
}

/** Whether what was typed is the count, with or without separators and spaces. */
export function typedMatches(typed: string, expected: string): boolean {
  const digits = (s: string) => s.replace(/[\s,.'’_]/g, "");
  return digits(typed) !== "" && digits(typed) === digits(expected);
}
