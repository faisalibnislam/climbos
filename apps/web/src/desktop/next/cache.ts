// next/cache in the desktop bundle. Revalidating a path after a change
// re-runs the open page's loaders (the desktop "refresh"); there is no
// server cache to tag or expire.
/* eslint-disable @typescript-eslint/no-unused-vars -- the signatures match what callers pass */
import { refreshData } from "../data/cache";

export function revalidatePath(_path?: string, _type?: "page" | "layout"): void {
  refreshData();
}

export function revalidateTag(_tag?: string, _profile?: unknown): void {
  refreshData();
}

export function updateTag(_tag?: string): void {
  refreshData();
}

export function refresh(): void {
  refreshData();
}

export function unstable_cache<A extends unknown[], R>(fn: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  return fn;
}

export function unstable_noStore(): void {}
export function cacheLife(_profile?: unknown): void {}
export function cacheTag(..._tags: string[]): void {}
export const unstable_cacheLife = cacheLife;
export const unstable_cacheTag = cacheTag;
