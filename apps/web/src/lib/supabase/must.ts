/**
 * The data of a Supabase response, or a thrown error, so a failed read
 * reaches the route's error.tsx (with Try again) instead of rendering as an
 * empty state that looks like lost data.
 */
export function must<T>(res: { data: T; error: { message: string } | null }, what: string): T {
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
  return res.data;
}
