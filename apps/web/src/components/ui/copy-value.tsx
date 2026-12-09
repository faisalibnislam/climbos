"use client";

import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { toast } from "./toast";
import { Tooltip } from "./tooltip";
import { IconArrowUpRightFromSquare, IconCheck, IconCopy } from "@/components/icons";
import { openInBrowser, webHost, webUrl } from "@/lib/open-external";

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

export function CopyValue({
  value,
  label,
  children,
  className = "",
  open,
}: {
  /** The exact text to copy. Null, undefined or blank: no button. */
  value: string | null | undefined;
  /** What it is, for the button's label: "email" gives "Copy email". */
  label: string;
  /** How the value shows (a link, say). Defaults to the value, truncated. */
  children?: ReactNode;
  className?: string;
  /**
   * A web page to open (a website, a LinkedIn or social profile, a source): an ↗ button beside Copy opens it in the
   * person's browser (the Mac's default browser in the app, never the climbOS window). A bare domain is opened as
   * https://; anything that isn't http or https gets no button. The value's own text keeps its own action.
   */
  open?: string | null;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const text = typeof value === "string" && value.trim() ? value : null;
  const shown = children ?? (text ? <span className="min-w-0 truncate">{text}</span> : null);
  const url = webUrl(open);
  if (!text) return url ? <span data-selectable="" className={`group/copy inline-flex min-w-0 max-w-full items-center gap-1 ${className}`}>{shown}<OpenButton url={url} /></span> : <>{shown}</>;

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
    // data-selectable: in the Mac app, where chrome can't be highlighted, a copyable value always can (desktop/shell/app-feel.ts).
    <span data-selectable="" className={`group/copy inline-flex min-w-0 max-w-full items-center gap-1 ${className}`}>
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
          {copied ? <IconCheck className="size-3.5" /> : <IconCopy className="size-3.5" />}
        </button>
        {copied ? (
          <span aria-hidden="true" className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 -translate-x-1/2 whitespace-nowrap rounded-chip bg-fg px-1.5 py-0.5 text-meta text-shell shadow-md">
            Copied
          </span>
        ) : null}
      </span>
      {url ? <OpenButton url={url} /> : null}
      <span role="status" className="sr-only">
        {copied ? `Copied ${label}` : ""}
      </span>
    </span>
  );
}

/** Shown like Copy (on hover of the value and on keyboard focus); always on touch screens. */
const hoverReveal = "opacity-0 group-hover/copy:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100";

/** The ↗ beside Copy: opens the page in the person's browser, with a Tooltip and aria-label saying where. */
export function OpenButton({ url }: { url: string }) {
  const words = `Open ${webHost(url)} in your browser`;
  return (
    <Tooltip content={words} className="inline-flex shrink-0">
      <button
        type="button"
        aria-label={words}
        onClick={(e: MouseEvent) => {
          // Inside a clickable row or a link: only the ↗ opens the real site.
          e.preventDefault();
          e.stopPropagation();
          void openInBrowser(url).then((ok) => {
            if (!ok) toast("We couldn't open your browser", { description: "Copy the address and open it yourself.", tone: "error" });
          });
        }}
        className={`grid size-5 shrink-0 place-items-center rounded-tiny text-fg-3 outline-none transition-opacity duration-100 hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-sage ${hoverReveal}`}
      >
        <IconArrowUpRightFromSquare className="size-3" />
      </button>
    </Tooltip>
  );
}

/**
 * An email that breaks onto a second line at the @ first, never mid-word when
 * there's room. `keep` (tables, which scroll sideways) never breaks either
 * half; elsewhere a half wider than its box (a narrow rail) still wraps
 * rather than spilling out.
 */
export function EmailText({ email, className = "", keep = false }: { email: string; className?: string; keep?: boolean }) {
  const at = email.lastIndexOf("@");
  if (at <= 0) return <span className={`min-w-0 [overflow-wrap:anywhere] ${className}`}>{email}</span>;
  const half = keep ? "whitespace-nowrap" : "inline-block max-w-full [overflow-wrap:anywhere]";
  return (
    <span className={`min-w-0 ${className}`}>
      <span className={half}>{email.slice(0, at)}</span>
      <wbr />
      <span className={half}>@{email.slice(at + 1)}</span>
    </span>
  );
}

/** A domain that wraps only after its dots (fennickandrowearchitects.<wbr>example), never one letter per line. */
export function DomainText({ domain, className = "" }: { domain: string; className?: string }) {
  const parts = domain.split(".");
  return (
    <span className={`min-w-0 ${className}`}>
      {parts.map((p, i) => (
        <span key={i}>
          <span className="whitespace-nowrap">{i < parts.length - 1 ? `${p}.` : p}</span>
          {i < parts.length - 1 ? <wbr /> : null}
        </span>
      ))}
    </span>
  );
}
