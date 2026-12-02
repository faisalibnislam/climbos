// climbOS for Mac's commands in the main window (desktop bundle only): the menu bar's page commands, notification
// actions, and what the page tells the menu bar and the menu bar icon. Mounted once by the root layout (./root.tsx).
//
// - Menu.command {id}: Go › Leads navigates, View › Hide Sidebar toggles the sidebar, Edit › Search opens the command
//   palette, View › Appearance changes the theme (saved like Settings › Your profile does), File › New Company opens
//   Quick Add, File › Share presses the page's Share button.
// - Menu.setState: sent whenever the page, the sidebar or the theme changes, so items enable and tick.
// - Notify.action {action: "approve"}: the person chose Approve on an approval's notification, which showed what it
//   approves. It runs as them through the same decide_approval as the Approvals page; a notification says the result.

import { useRouter, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { openPalette, SIDEBAR_TOGGLE_EVENT } from "@/app/app/[slug]/sidebar-frame";
import { toast } from "@/components/ui/toast";
import { desktopBridge, type DesktopBridge } from "@/lib/desktop/bridge";
import { isPageCommand, menuStateFor, pathFor, type PageCommand, type Theme } from "@/lib/desktop/menu";
import { installMacChrome } from "./mac-chrome";

function currentTheme(): Theme {
  const t = document.documentElement.getAttribute("data-theme");
  return t === "light" || t === "dark" ? t : "system";
}

/** Shown (true), collapsed to icons (false), or no sidebar on this page (null). */
function sidebarShown(): boolean | null {
  const aside = document.querySelector("[data-app-sidebar]");
  if (!aside) return null;
  return !aside.hasAttribute("data-compact");
}

async function setTheme(theme: Theme) {
  const [{ saveMyTheme }, { applyTheme }] = await Promise.all([import("@/app/user-settings-actions"), import("@/app/app/[slug]/settings/profile/profile-settings")]);
  applyTheme(theme);
  const r = await saveMyTheme(theme);
  if (r && "error" in r && r.error) toast("The theme wasn't saved", { description: r.error, tone: "error" });
}

/** Runs one page command (exported for tests). */
export async function runCommand(id: PageCommand, deps: { navigate: (href: string) => void; back: () => void; forward: () => void; slug: string; bridge: DesktopBridge }) {
  const href = pathFor(id, deps.slug);
  switch (id) {
    case "go.back":
      return deps.back();
    case "go.forward":
      return deps.forward();
    case "edit.search":
      return openPalette();
    case "edit.find": {
      // The page's own search or filter field when it has one, else the command palette.
      const field = document.querySelector<HTMLInputElement>("[data-page-search], main input[type='search']");
      if (field) {
        field.focus();
        field.select();
      } else openPalette();
      return;
    }
    case "view.sidebar":
      window.dispatchEvent(new Event(SIDEBAR_TOGGLE_EVENT));
      return;
    case "view.appearance-light":
    case "view.appearance-dark":
    case "view.appearance-system":
      return setTheme(id.slice("view.appearance-".length) as Theme);
    case "view.sync":
      window.location.hash = "sync";
      return;
    case "file.new-company":
      return void deps.bridge.quietly("QuickAdd", "open", { mode: "company" });
    case "file.new-note":
      return void deps.bridge.quietly("QuickAdd", "open", { mode: "note" });
    case "file.share":
      document.querySelector<HTMLButtonElement>("[data-share-target]")?.click();
      return;
    default:
      if (href) deps.navigate(href);
  }
}

/** Approves from a notification as the person signed in (exported for tests). */
export async function approveFromNotification(data: { approvalId?: unknown; title?: unknown }, bridge: DesktopBridge): Promise<string | null> {
  const id = typeof data.approvalId === "string" ? data.approvalId : "";
  const title = typeof data.title === "string" && data.title ? data.title.replace(/^Approval needed: /, "") : "the approval";
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const { decideApproval } = await import("@/app/actions");
  const fd = new FormData();
  fd.set("id", id);
  fd.set("decision", "approve");
  fd.set("note", "Approved from a Mac notification");
  const r = await decideApproval({}, fd);
  const ok = !!r && "ok" in r && !!r.ok;
  const message = ok ? `Approved: ${title}` : (r && "error" in r && r.error) || "We couldn't approve this. Try again.";
  void bridge.quietly("Notify", "show", { title: ok ? "Approved" : "Not approved", body: ok ? title : `${title}: ${message}`, link: "/app" });
  toast(ok ? "Approved" : "Not approved", { description: ok ? title : message, tone: ok ? "success" : "error" });
  return message;
}

export function DesktopCommands() {
  const router = useRouter();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const pathRef = useRef(path);
  pathRef.current = path;

  // The window chrome (drag areas, window buttons, theme, focus rings).
  useEffect(() => {
    const bridge = desktopBridge();
    if (!bridge.available || bridge.boot?.window !== "main") return;
    return installMacChrome(bridge);
  }, []);

  // Commands from the menu bar and actions from notifications.
  useEffect(() => {
    const bridge = desktopBridge();
    if (!bridge.available) return;
    const offMenu = bridge.on("Menu", "command", (data) => {
      const id = (data as { id?: unknown } | null)?.id;
      if (!isPageCommand(id)) return;
      const slug = /^\/app\/([^/]+)/.exec(pathRef.current)?.[1] ?? "";
      void runCommand(id, { navigate: (href) => void router.navigate({ href }), back: () => router.history.back(), forward: () => router.history.forward(), slug, bridge });
    });
    const offNotify = bridge.on("Notify", "action", (data) => {
      const d = (data ?? {}) as { action?: unknown; approvalId?: unknown; title?: unknown };
      if (d.action === "approve") void approveFromNotification(d, bridge);
    });
    return () => {
      offMenu();
      offNotify();
    };
  }, [router]);

  // The menu bar's state: on every page, and when the sidebar or theme changes.
  useEffect(() => {
    const bridge = desktopBridge();
    if (!bridge.available) return;
    let last = "";
    const send = () => {
      const s = menuStateFor(pathRef.current, { sidebar: sidebarShown(), theme: currentTheme() });
      const key = JSON.stringify(s);
      if (key === last) return;
      last = key;
      void bridge.quietly("Menu", "setState", s);
    };
    send();
    let pending = 0;
    const soon = () => {
      if (pending) return;
      pending = window.setTimeout(() => {
        pending = 0;
        send();
      }, 150);
    };
    const watch = new MutationObserver(soon);
    watch.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-compact", "data-theme", "data-share-target"] });
    return () => {
      watch.disconnect();
      if (pending) clearTimeout(pending);
    };
  }, [path]);

  return null;
}
