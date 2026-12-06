"use client";

// Share and drag-out in climbOS for Mac (docs/native-rust-plan.md section 5, item 7d; the app's side is
// apps/mac/src-tauri/src/desktop/share.rs). Neither shows on the website or in an older app without them.
//
// - ShareButton: the Mac's Share menu (Mail, Messages, AirDrop, Notes…) for a record or list (its text and web
//   address) or a file the page builds (an export). File › Share… in the menu bar presses it (data-share-target).
// - FileChip: an export as a file you can drag out of the window to Finder, Mail or the desktop, with Share beside
//   it. The file is written where it's dropped, from what the page builds while the drag goes on.

import { useRef, useState, type DragEvent } from "react";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
import { desktopBridge, type DesktopBridge } from "@/lib/desktop/bridge";

type Rect = [number, number, number, number];
const rectOf = (el: Element | null): Rect => {
  const r = el?.getBoundingClientRect();
  return r ? [r.left, r.top, r.width, r.height] : [0, 0, 1, 1];
};

export type ShareWhat = { text?: string; url?: string | null; file?: { name: string; build: () => Promise<string> } };

/** Shows the Share menu under `anchor`. */
export async function share(what: ShareWhat, anchor: Element | null, bridge: DesktopBridge = desktopBridge()): Promise<void> {
  const options: Record<string, unknown> = { rect: rectOf(anchor) };
  if (what.text) options.text = what.text;
  if (what.url) options.url = what.url;
  if (what.file) {
    options.name = what.file.name;
    options.fileText = await what.file.build();
  }
  try {
    await bridge.call("Share", "show", options);
  } catch (e) {
    toast("Couldn't share", { description: e instanceof Error ? e.message : undefined, tone: "error" });
  }
}

/** A record's or list's Share button (only in climbOS for Mac). */
export function ShareButton({ label = "Share…", bridge = desktopBridge(), ...what }: ShareWhat & { label?: string; bridge?: DesktopBridge }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [pending, setPending] = useState(false);
  if (!bridge.has("share")) return null;
  return (
    <Button
      ref={ref}
      type="button"
      variant="secondary"
      data-share-target=""
      pending={pending}
      onClick={() => {
        setPending(true);
        void share(what, ref.current, bridge).finally(() => setPending(false));
      }}
    >
      {label}
    </Button>
  );
}

/** Starts dragging a page-built file out of the window; the page sends the file while the drag goes on. */
export async function dragOut(name: string, build: () => Promise<string>, bridge: DesktopBridge = desktopBridge()): Promise<boolean> {
  const started = bridge.call<{ started: boolean; token: string }>("Share", "dragFile", { name });
  const [r, text] = await Promise.all([started, build()]);
  if (!r.started) return false;
  await bridge.call("Share", "provide", { token: r.token, fileText: text });
  return true;
}

/** An export as a file: drag it out, or Share it. */
export function FileChip({ name, build, bridge = desktopBridge() }: { name: string; build: () => Promise<string>; bridge?: DesktopBridge }) {
  const ref = useRef<HTMLDivElement>(null);
  if (!bridge.has("dragOut")) return null;
  const onDragStart = (e: DragEvent<HTMLDivElement>) => {
    // The Mac's own drag (a file promise), not the web view's.
    e.preventDefault();
    void dragOut(name, build, bridge).catch(() => toast("Couldn't drag that file out", { tone: "error" }));
  };
  return (
    <div className="mt-2 flex items-center gap-2">
      <Tooltip content="Drag to Finder, Mail or the desktop">
        <div
          ref={ref}
          draggable="true"
          onDragStart={onDragStart}
          aria-label={`${name}: drag to Finder, Mail or the desktop`}
          className="flex min-w-0 items-center gap-2 rounded-control border border-line-2 bg-surface px-2 py-1 text-meta text-fg shadow-xs"
          data-file-chip=""
        >
          <span aria-hidden className="rounded-tiny bg-sage-soft px-1 text-caption text-sage">CSV</span>
          <span className="truncate">{name}</span>
        </div>
      </Tooltip>
      {bridge.has("share") ? (
        <button type="button" className="shrink-0 text-meta text-sage underline underline-offset-2" onClick={() => void share({ file: { name, build } }, ref.current, bridge)}>
          Share…
        </button>
      ) : null}
    </div>
  );
}
