"use client";

// Settings › Your profile › climbOS for Mac: Quick Add's shortcut, which works from any app. Saved as soon as it's
// pressed (the app keeps it, apps/mac/src-tauri/src/desktop/quick_add.rs). Only in climbOS for Mac.

import { useEffect, useState } from "react";
import { Card } from "@/components/ui";
import { buttonClass } from "@/components/ui/styles";
import { desktopBridge, type DesktopBridge } from "@/lib/desktop/bridge";

/** An accelerator as the Mac writes it: "Alt+Shift+Space" → "⌥⇧Space". */
export function shortcutLabel(accelerator: string): string {
  if (!accelerator) return "None";
  const parts = accelerator.split("+");
  const key = parts.pop() ?? "";
  const has = (...names: string[]) => parts.some((p) => names.includes(p));
  return `${has("Ctrl", "Control") ? "⌃" : ""}${has("Alt", "Option") ? "⌥" : ""}${has("Shift") ? "⇧" : ""}${has("Cmd", "Command", "CmdOrCtrl", "Super") ? "⌘" : ""}${key}`;
}

const NAMED: Record<string, string> = { " ": "Space", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", Enter: "Return", Backspace: "Backspace", Tab: "Tab" };

/** The accelerator a key press makes, or null while only modifiers are down or without ⌘, ⌥ or ⌃. */
export function acceleratorOf(e: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "altKey" | "ctrlKey" | "shiftKey">): string | null {
  if (["Meta", "Alt", "Control", "Shift"].includes(e.key)) return null;
  if (!e.metaKey && !e.altKey && !e.ctrlKey) return null;
  // With ⌥ the key gives another character (⌥A is å): the physical key decides.
  let key = NAMED[e.key] ?? (/^F\d{1,2}$/.test(e.key) ? e.key : null);
  if (!key) {
    const m = /^(Key|Digit)([A-Z0-9])$/.exec(e.code);
    if (m) key = m[2]!;
    else if (e.code === "Space") key = "Space";
    else if (e.key.length === 1) key = e.key.toUpperCase();
  }
  if (!key) return null;
  const mods = [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Cmd"].filter(Boolean);
  return [...mods, key].join("+");
}

type Shortcut = { shortcut: string; error: string | null; default: string };

export function MacAppSettings({ bridge = desktopBridge() }: { bridge?: DesktopBridge }) {
  const [state, setState] = useState<Shortcut | null>(null);
  const [recording, setRecording] = useState(false);
  const [saving, setSaving] = useState(false);
  const on = bridge.has("quickAdd");

  useEffect(() => {
    if (!on) return;
    void bridge.quietly<Shortcut>("QuickAdd", "getShortcut").then(setState);
  }, [bridge, on]);

  useEffect(() => {
    if (!recording) return;
    void bridge.quietly("QuickAdd", "pauseShortcut", { paused: true });
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") return setRecording(false);
      const accel = e.key === "Backspace" && !e.metaKey && !e.altKey && !e.ctrlKey ? "" : acceleratorOf(e);
      if (accel === null) return;
      setRecording(false);
      setSaving(true);
      void bridge
        .call<{ shortcut: string; error: string | null }>("QuickAdd", "setShortcut", { shortcut: accel })
        .then((r) => setState((s) => ({ default: s?.default ?? "", ...r })))
        .catch((err: unknown) => setState((s) => (s ? { ...s, error: err instanceof Error ? err.message : "That wasn't saved." } : s)))
        .finally(() => setSaving(false));
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      void bridge.quietly("QuickAdd", "pauseShortcut", { paused: false });
    };
  }, [recording, bridge]);

  if (!on || !state) return null;
  return (
    <Card className="flex flex-col gap-3 p-5">
      <div className="flex flex-col gap-0.5">
        <span className="text-ui font-medium">Quick Add shortcut</span>
        <span className="text-meta text-fg-2">Add a company, person or note, or search, from any app.</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={buttonClass("secondary", "md", "min-w-32 justify-center tnum")} onClick={() => setRecording(true)} aria-live="polite" disabled={saving}>
          {recording ? "Press the shortcut" : shortcutLabel(state.shortcut)}
        </button>
        {state.shortcut !== state.default && state.default ? (
          <button
            type="button"
            className="text-meta text-sage underline underline-offset-2"
            onClick={() => void bridge.call<{ shortcut: string; error: string | null }>("QuickAdd", "setShortcut", { shortcut: state.default }).then((r) => setState({ ...state, ...r }))}
          >
            Use {shortcutLabel(state.default)}
          </button>
        ) : null}
      </div>
      {recording ? <span className="text-meta text-fg-2">Esc cancels, Delete turns the shortcut off.</span> : null}
      {state.error ? (
        <span role="alert" className="text-meta text-red">
          {state.error}
        </span>
      ) : null}
    </Card>
  );
}
