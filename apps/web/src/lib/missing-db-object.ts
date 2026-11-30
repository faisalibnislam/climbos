/**
 * True when a Supabase error means a function or table isn't there yet:
 * the code was deployed before its migration was applied. Callers use the
 * slower path that works without it, and every other error still throws.
 */
export function isMissingDbObject(error: { code?: string } | null | undefined): boolean {
  return !!error?.code && ["PGRST202", "PGRST205", "42883", "42P01"].includes(error.code);
}
