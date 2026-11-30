// Must match public.lead_search_cache_key() in
// supabase/migrations/20261130150000_lead_search_cache_v4.sql (tests check both agree).

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

export function leadSearchCacheKey(category: string, place: string): string {
  return `lead_search:v4:${norm(category)}|${norm(place)}`;
}
