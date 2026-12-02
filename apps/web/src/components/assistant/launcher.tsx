"use client";

// The assistant's floating button, bottom right on every page of the app
// (both bundles: app/app/layout.tsx and admin/layout.tsx render it). It costs
// nothing until it's opened: a button and one key listener. The panel, the
// tools and the AI code load on first open (React.lazy). ⌘J (Ctrl+J
// elsewhere) opens and closes it from anywhere; Escape closes it.

import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { IconChat } from "@/components/icons";
import { Tooltip } from "@/components/ui/tooltip";

const Panel = lazy(() => import("./panel"));

/** The workspace the page belongs to; on Admin pages, the one last opened. */
function slugOf(pathname: string): string | null {
  const m = pathname.match(/^\/app\/([^/]+)/);
  if (m) return decodeURIComponent(m[1]!);
  try {
    return localStorage.getItem("climbos.assistant.slug");
  } catch {
    return null;
  }
}

/** Whether ⌘J / Ctrl+J was pressed (and not inside a field that uses it). */
export function isAssistantShortcut(e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">): boolean {
  return (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "j";
}

// It reads the address (usePathname), so it sits in its own Suspense boundary: Next's
// production build won't prerender a page that reads the address outside one.
export function AssistantLauncher() {
  return (
    <Suspense fallback={null}>
      <Launcher />
    </Suspense>
  );
}

function Launcher() {
  const pathname = usePathname() ?? "/";
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const slug = slugOf(pathname);
  // Ask climbOS is the assistant at full size: no bubble on top of it.
  const onAskPage = /^\/app\/[^/]+\/ask(\/|$)/.test(pathname);

  useEffect(() => {
    const m = pathname.match(/^\/app\/([^/]+)/);
    if (m) {
      try {
        localStorage.setItem("climbos.assistant.slug", decodeURIComponent(m[1]!));
      } catch {
        // Private windows: the Admin pages then ask to open a workspace first.
      }
    }
  }, [pathname]);

  const toggle = useCallback(() => {
    setLoaded(true);
    setOpen((o) => !o);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isAssistantShortcut(e)) return;
      e.preventDefault();
      if (onAskPage) {
        (document.getElementById("assistant-input") as HTMLTextAreaElement | null)?.focus();
        return;
      }
      toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle, onAskPage]);

  const close = useCallback(() => {
    setOpen(false);
    // Focus goes back to the button that opened it.
    requestAnimationFrame(() => button.current?.focus());
  }, []);

  if (onAskPage) return null;

  return (
    <>
      {!open ? (
        <Tooltip content="Assistant (⌘J)" side="left" className="fixed bottom-4 right-4 z-[60] flex print:hidden">
          <button
            ref={button}
            type="button"
            onClick={toggle}
            aria-label="Open the climbOS assistant (⌘J)"
            aria-haspopup="dialog"
            aria-expanded={false}
            className="inline-flex size-11 items-center justify-center rounded-panel border border-line bg-surface text-fg shadow-md outline-none transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-fg-3"
          >
            <IconChat className="size-5" />
          </button>
        </Tooltip>
      ) : null}
      {loaded && open ? (
        <Suspense fallback={null}>
          <Panel slug={slug} mode="float" onClose={close} onExpand={slug ? () => (setOpen(false), router.push(`/app/${slug}/ask`)) : undefined} />
        </Suspense>
      ) : null}
    </>
  );
}

