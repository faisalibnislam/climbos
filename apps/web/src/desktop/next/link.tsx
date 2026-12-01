// next/link in the desktop bundle: a plain <a> that navigates in the window
// and loads the next page's data when hovered, like Next's prefetch.
/* eslint-disable @typescript-eslint/no-unused-vars -- the signatures match what callers pass */
import { useRouter } from "@tanstack/react-router";
import { forwardRef, type AnchorHTMLAttributes, type MouseEvent, type ReactNode } from "react";

type UrlObject = { pathname?: string | null; query?: Record<string, string | number | boolean | readonly (string | number | boolean)[] | null | undefined> | string | null; hash?: string | null };

export type LinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & {
  href: string | UrlObject;
  replace?: boolean;
  scroll?: boolean;
  prefetch?: boolean | null | "auto";
  shallow?: boolean;
  passHref?: boolean;
  legacyBehavior?: boolean;
  locale?: string | false;
  onNavigate?: (e: { preventDefault: () => void }) => void;
  children?: ReactNode;
};

export function hrefOf(href: string | UrlObject): string {
  if (typeof href === "string") return href;
  let q = "";
  if (typeof href.query === "string") q = href.query ? `?${href.query.replace(/^\?/, "")}` : "";
  else if (href.query) {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(href.query)) {
      if (v == null) continue;
      for (const one of Array.isArray(v) ? v : [v]) p.append(k, String(one));
    }
    const s = p.toString();
    q = s ? `?${s}` : "";
  }
  const hash = href.hash ? (href.hash.startsWith("#") ? href.hash : `#${href.hash}`) : "";
  return `${href.pathname ?? ""}${q}${hash}`;
}

/** Same window, same origin, plain left click: the router handles it. Anything else is the browser's. */
export function isInAppClick(e: MouseEvent<HTMLAnchorElement>, href: string, target?: string): boolean {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return false;
  if (target && target !== "_self") return false;
  if (!href || href.startsWith("#")) return false;
  try {
    const url = new URL(href, window.location.href);
    if (url.origin !== window.location.origin) return false;
    // Engine endpoints, files and API routes are served by the local server, not the router.
    if (/^\/(__climbos|api|rest|auth|storage)\//.test(url.pathname)) return false;
  } catch {
    return false;
  }
  return true;
}

const Link = forwardRef<HTMLAnchorElement, LinkProps>(function Link(
  { href, replace, scroll, prefetch, shallow: _shallow, passHref: _passHref, legacyBehavior: _legacy, locale: _locale, onNavigate, onClick, onMouseEnter, onFocus, target, children, ...rest },
  ref,
) {
  const router = useRouter();
  const to = hrefOf(href);
  const preload = () => {
    if (prefetch === false) return;
    try {
      const url = new URL(to, window.location.href);
      if (url.origin === window.location.origin) void router.preloadRoute({ href: url.pathname + url.search } as never).catch(() => {});
    } catch {
      // Not a URL the router knows.
    }
  };
  return (
    <a
      ref={ref}
      href={to}
      target={target}
      {...rest}
      onMouseEnter={(e) => {
        onMouseEnter?.(e);
        preload();
      }}
      onFocus={(e) => {
        onFocus?.(e);
        preload();
      }}
      onClick={(e) => {
        onClick?.(e);
        if (!isInAppClick(e, to, target)) return;
        let prevented = false;
        onNavigate?.({ preventDefault: () => (prevented = true) });
        e.preventDefault();
        if (prevented) return;
        void router.navigate({ href: to, replace: Boolean(replace), resetScroll: scroll !== false });
      }}
    >
      {children}
    </a>
  );
});

export default Link;

export function useLinkStatus(): { pending: boolean } {
  return { pending: false };
}
