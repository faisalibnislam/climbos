"use client";

import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Check } from "./glyphs";
import { toast } from "./toast";

/*
  A value with a one-click copy button beside it. The button shows on hover
  or keyboard focus (always on touch screens), copies the exact value and
  confirms with a small "Copied" bubble, not a native alert. The value itself
  keeps its own action: a mailto, tel or web link still opens.

  Empty values get no button: pass null and only `children` renders.
  Works the same in the desktop bundle (same component; the clipboard
  falls back to a selection copy when the async clipboard is refused).
*/

/** Copies text to the clipboard. False when the window refused both ways. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Refused (no permission, not focused): try the selection copy below.
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    area.style.pointerEvents = "none";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

const CopyGlyph = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="size-3.5">
    <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
    <path d="M10.5 5.5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5" />
  </svg>
);

export function CopyValue({
  value,
  label,
  children,
  className = "",
}: {
  /** The exact text to copy. Null, undefined or blank: no button. */
  value: string | null | undefined;
  /** What it is, for the button's label: "email" gives "Copy email". */
  label: string;
  /** How the value shows (a link, say). Defaults to the value, truncated. */
  children?: ReactNode;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const text = typeof value === "string" && value.trim() ? value : null;
  const shown = children ?? (text ? <span className="min-w-0 truncate">{text}</span> : null);
  if (!text) return <>{shown}</>;

  const copy = async (e: MouseEvent) => {
    // Inside a clickable row or a link: copying shouldn't open anything.
    e.preventDefault();
    e.stopPropagation();
    if (!(await copyText(text))) {
      toast("We couldn't copy that", { description: "Select the text and copy it instead.", tone: "error" });
      return;
    }
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  };

  return (
    <span className={`group/copy inline-flex min-w-0 max-w-full items-center gap-1 ${className}`}>
      {shown}
      <span className="relative inline-flex shrink-0">
        <button
          type="button"
          aria-label={`Copy ${label}`}
          onClick={copy}
          className={`grid size-5 place-items-center rounded-tiny outline-none transition-opacity duration-100 hover:bg-hover hover:text-fg focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-sage ${
            copied ? "text-sage opacity-100" : "text-fg-3 opacity-0 group-hover/copy:opacity-100 [@media(hover:none)]:opacity-100"
          }`}
        >
          {copied ? <Check className="size-3.5" /> : <CopyGlyph />}
        </button>
        {copied ? (
          <span aria-hidden="true" className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 -translate-x-1/2 whitespace-nowrap rounded-chip bg-fg px-1.5 py-0.5 text-meta text-shell shadow-md">
            Copied
          </span>
        ) : null}
      </span>
      <span role="status" className="sr-only">
        {copied ? `Copied ${label}` : ""}
      </span>
    </span>
  );
}
