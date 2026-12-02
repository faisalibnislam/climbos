// The desktop bundle's root layout: what app/layout.tsx does for the Next.js
// build (fonts and the before-paint script are in index.html), plus the
// window's own plumbing.
import { useRouter } from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";
import { UIProvider } from "@/components/ui/provider";
import { installConnectLinks } from "@/lib/connect-account";
import { refreshData } from "../data/cache";
import { db } from "../data/client";
import { signOutOfDesktop } from "../data/engine";
import { installAppFeel } from "./app-feel";
import { DesktopCommands } from "./desktop-commands";
import { LinkMenu } from "./link-menu";

export function RootLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  // A Mac app, not a web page: right-click menus, no selecting chrome, no dragging images, no reload or zoom (./app-feel.ts).
  useEffect(() => installAppFeel(), []);
  useEffect(() => {
    // Plain <a href> links inside the app (not next/link) navigate in the window too, instead of reloading it.
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin || /^\/(__climbos|api|rest|auth|storage)\//.test(url.pathname)) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search && url.hash) return;
      e.preventDefault();
      void router.navigate({ href: url.pathname + url.search + url.hash });
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [router]);
  useEffect(() => {
    // The account menu's Sign out is a plain form POST to /auth/sign-out (a Next.js route): here the engine does it.
    const onSubmit = (e: SubmitEvent) => {
      const form = e.target as HTMLFormElement | null;
      if (form?.getAttribute("action") !== "/auth/sign-out") return;
      e.preventDefault();
      void signOutOfDesktop(() => db().auth.signOut());
    };
    document.addEventListener("submit", onSubmit, true);
    return () => document.removeEventListener("submit", onSubmit, true);
  }, []);
  // Every area's Connect links (/api/connections/*/start) run through the engine's one-click sign-in with a progress panel (lib/connect-account.tsx).
  useEffect(() => installConnectLinks((next) => (next ? void router.navigate({ href: next }) : void refreshData())), [router]);
  return (
    <UIProvider>
      {children}
      <LinkMenu />
      {/* climbOS for Mac: the menu bar's commands, notification actions, the window chrome (./desktop-commands.tsx). */}
      <DesktopCommands />
    </UIProvider>
  );
}
