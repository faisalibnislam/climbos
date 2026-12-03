"use server";

// Common Crawl's link rank file. It's kept on each Mac (climbOS for Mac fetches it on its own idle time; the
// desktop twin asks the app), so on the website it's never available and rank lookups return nothing.

import { sharedRankStore } from "@climbos/seo";
import { adminRole } from "@/lib/admin";
import type { RankFileState } from "@/lib/rank-file";

export type { RankFileState } from "@/lib/rank-file";

/** Where the rank file stands on this computer (the Data sources card polls it). */
export async function rankFileState(): Promise<RankFileState> {
  if (!(await adminRole())) return { available: false, status: { state: "missing" } };
  const store = sharedRankStore();
  return { available: store.enabled, status: await store.status() };
}
