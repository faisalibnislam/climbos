// next/navigation in the desktop bundle, on TanStack Router. Shared client
// components keep calling useRouter(), usePathname(), useParams() and
// useSearchParams(); loaders and pages keep calling notFound() and redirect().
import { isNotFound, isRedirect, notFound as tsNotFound, redirect as tsRedirect, useLocation, useParams as tsUseParams, useRouter as tsUseRouter, useRouterState } from "@tanstack/react-router";
import { useMemo } from "react";
import { refreshData } from "../data/cache";

export class ReadonlyURLSearchParams extends URLSearchParams {}

export enum RedirectType {
  push = "push",
  replace = "replace",
}

/** Next's app router instance: push and replace navigate, refresh re-runs the page's loaders (like re-rendering on the server). */
export function useRouter() {
  const router = tsUseRouter();
  return useMemo(
    () => ({
      push: (href: string, opts?: { scroll?: boolean }) => void router.navigate({ href, resetScroll: opts?.scroll !== false }),
      replace: (href: string, opts?: { scroll?: boolean }) => void router.navigate({ href, replace: true, resetScroll: opts?.scroll !== false }),
      refresh: () => void refreshData(),
      back: () => router.history.back(),
      forward: () => router.history.forward(),
      prefetch: (href: string) => void router.preloadRoute({ href } as never).catch(() => {}),
    }),
    [router],
  );
}

export function usePathname(): string {
  return useLocation({ select: (l) => l.pathname });
}

/** The URL's dynamic segments under Next's names: `[slug]` is `slug`, a catch-all `[...path]` is `path` (an array). */
export function useParams<T extends Record<string, string | string[] | undefined> = Record<string, string | string[] | undefined>>(): T {
  const params = tsUseParams({ strict: false }) as Record<string, string>;
  // Catch-all segments: the route builder records the Next name in the route's staticData.
  const splatName = useRouterState({ select: (s) => (s.matches.at(-1)?.staticData as { splatName?: string } | undefined)?.splatName });
  return useMemo(() => nextParams(params, splatName), [params, splatName]) as T;
}

export function nextParams(params: Record<string, string>, splatName?: string): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(params)) if (k !== "_splat") out[k] = v;
  if (params._splat !== undefined && splatName) out[splatName] = params._splat.split("/").filter(Boolean);
  return out;
}

export function useSearchParams(): ReadonlyURLSearchParams {
  const search = useLocation({ select: (l) => l.searchStr });
  return useMemo(() => new ReadonlyURLSearchParams(search), [search]);
}

export function useSelectedLayoutSegment(): string | null {
  return null;
}

export function useSelectedLayoutSegments(): string[] {
  return [];
}

/** Thrown from a loader or a render: the nearest not-found.tsx shows. */
export function notFound(): never {
  throw tsNotFound();
}

/** Thrown from a loader or a render: the router goes there instead (the root catches it during render). */
export function redirect(href: string, type?: RedirectType): never {
  throw tsRedirect({ href, replace: type !== RedirectType.push });
}

export const permanentRedirect = redirect;

export function forbidden(): never {
  throw new Error("You don't have access to this page.");
}

export function unauthorized(): never {
  throw new Error("Sign in first.");
}

/** Lets the router's own signals (not found, redirect) through a try/catch, as on the server. */
export function unstable_rethrow(e: unknown): void {
  if (isRedirect(e) || isNotFound(e)) throw e;
}
