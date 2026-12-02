"use client";

import { ContextMenu as BaseContext } from "@base-ui/react/context-menu";
import { Menu as Base } from "@base-ui/react/menu";
import { isValidElement, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import { IconArrowUpRightFromSquare, IconCopy } from "@/components/icons";
import { openInBrowser, webHost, webUrl } from "@/lib/open-external";
import { copyText } from "./copy-value";
import { toast } from "./toast";
import { groupLabelClass, itemClass, layerClass, popupClass, separatorClass } from "./styles";
import { Tooltip } from "./tooltip";

/** Whether a node shows any words (an icon-only trigger shows none). */
function hasText(n: ReactNode): boolean {
  if (n === null || n === undefined || typeof n === "boolean") return false;
  if (typeof n === "string") return n.trim().length > 0;
  if (typeof n === "number" || typeof n === "bigint") return true;
  if (Array.isArray(n)) return n.some(hasText);
  if (isValidElement(n)) return hasText((n.props as { children?: ReactNode }).children);
  return false;
}

/**
 * The tooltip an icon-only trigger ("⋯") gets: its aria-label, as DESIGN.md asks (an icon-only button has an
 * aria-label and a Tooltip with the same words). A trigger with words gets none.
 */
export function triggerTooltip(trigger: ReactElement): string | null {
  const props = trigger.props as { "aria-label"?: unknown; children?: ReactNode };
  const label = props["aria-label"];
  return typeof label === "string" && label.trim() && !hasText(props.children) ? label : null;
}

type Side = "top" | "bottom" | "left" | "right";
type Align = "start" | "center" | "end";

/**
 * Which climbOS context menu a DropdownMenu also is (the Mac app's right-click, apps/web/src/desktop/shell/app-feel.ts):
 * "row" opens for a right-click on its row (`data-context-row`), "record" on its record header (`data-context-record`),
 * "bulk" on a row inside a multi-row selection, "link" for links. The same menu, items and dialogs as the "⋯" button.
 */
export type ContextMenuKind = "row" | "record" | "bulk" | "link";

/** The event that opens a DropdownMenu at a point (right-click, or the Menu key / Shift+F10 at the focused element). */
export const MENU_OPEN_AT = "climbos:menu-open-at";
export type MenuOpenAt = { x: number; y: number; origin?: HTMLElement | null; data?: unknown };

/** Opens the menu whose trigger is `trigger` at (x, y); focus goes back to `origin` when it closes. */
export function openMenuAt(trigger: Element, at: MenuOpenAt): void {
  trigger.dispatchEvent(new CustomEvent<MenuOpenAt>(MENU_OPEN_AT, { detail: at }));
}

/** A zero-size box at a point: where a context menu opens. */
function pointAnchor(x: number, y: number) {
  const rect = { x, y, left: x, top: y, right: x, bottom: y, width: 0, height: 0 };
  return { getBoundingClientRect: () => ({ ...rect, toJSON: () => rect }) as DOMRect };
}

/**
 * A dropdown menu of actions. `trigger` is any button element; it gets the
 * open state, ARIA and keyboard handling (arrows, type-ahead, Escape, focus return).
 * With `contextMenu`, the same menu also opens at the pointer on a right-click (see ContextMenuKind).
 */
export function DropdownMenu({
  trigger,
  children,
  side = "bottom",
  align = "start",
  className = "",
  tooltip,
  contextMenu,
  onOpenAt,
}: {
  trigger: ReactElement;
  children: ReactNode;
  side?: Side;
  align?: Align;
  className?: string;
  /** The trigger's tooltip. Icon-only triggers get their aria-label by default; false for none. */
  tooltip?: ReactNode | false;
  /** Also this row's, record's, selection's or links' right-click menu. */
  contextMenu?: ContextMenuKind;
  /** Called with the opener's data before the menu opens at a point (the link menu reads its link). */
  onOpenAt?: (data: unknown) => void;
}) {
  const [open, setOpen] = useState(false);
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  const origin = useRef<HTMLElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const onOpenAtRef = useRef(onOpenAt);
  useEffect(() => {
    onOpenAtRef.current = onOpenAt;
  });
  useEffect(() => {
    const el = triggerRef.current;
    if (!el || !contextMenu) return;
    const openAt = (e: Event) => {
      const at = (e as CustomEvent<MenuOpenAt>).detail;
      onOpenAtRef.current?.(at.data);
      origin.current = at.origin ?? null;
      setPoint({ x: at.x, y: at.y });
      setOpen(true);
    };
    el.addEventListener(MENU_OPEN_AT, openAt);
    return () => el.removeEventListener(MENU_OPEN_AT, openAt);
  }, [contextMenu]);
  const anchor = useMemo(() => (point ? pointAnchor(point.x, point.y) : undefined), [point]);
  const tip = tooltip === undefined ? triggerTooltip(trigger) : tooltip;
  const button = <Base.Trigger render={trigger} ref={triggerRef} {...(contextMenu ? { "data-context-menu": contextMenu } : {})} />;
  return (
    <Base.Root
      modal={false}
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        // Opened from its button: under the button again.
        if (next) setPoint(null);
      }}
      onOpenChangeComplete={(next) => {
        if (next) return;
        setPoint(null);
        origin.current = null;
      }}
    >
      {tip ? (
        <Tooltip content={tip} className="inline-flex shrink-0">
          {button}
        </Tooltip>
      ) : (
        button
      )}
      <Base.Portal>
        <Base.Positioner
          className={layerClass}
          anchor={anchor}
          side={point ? "bottom" : side}
          align={point ? "start" : align}
          sideOffset={point ? 2 : 4}
          collisionPadding={8}
        >
          <Base.Popup
            className={`${popupClass} min-w-44 max-w-[min(20rem,var(--available-width))] p-1 ${className}`}
            // At the pointer, focus goes back to the row or link that was right-clicked (the "⋯" may be hidden).
            finalFocus={point ? () => origin.current ?? true : undefined}
          >
            {children}
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}

/**
 * A right-click menu with no visible "⋯" (rows and records whose actions are buttons and links): the same
 * DropdownMenu, opened only at the pointer or with the Menu key / Shift+F10.
 */
export function ContextOnlyMenu({ kind, label, children, onOpenAt }: { kind: ContextMenuKind; label: string; children: ReactNode; onOpenAt?: (data: unknown) => void }) {
  return (
    <DropdownMenu contextMenu={kind} tooltip={false} onOpenAt={onOpenAt} trigger={<button type="button" hidden tabIndex={-1} aria-label={label} />}>
      {children}
    </DropdownMenu>
  );
}

/**
 * A menu row that presses one of the page's own buttons (matched by `press`, a CSS selector) once the menu has
 * closed: a right-click menu offering a button that's already on screen (the person header's "Erase person").
 */
export function PressMenuItem({ press, children, tone }: { press: string; children: ReactNode; tone?: "default" | "danger" }) {
  return (
    <MenuItem tone={tone} onClick={() => setTimeout(() => document.querySelector<HTMLElement>(press)?.click(), 0)}>
      {children}
    </MenuItem>
  );
}

/** "Open bombardier.com in browser": the same opener as the ↗ beside Copy (lib/open-external.ts). Nothing for a non-web value. */
export function OpenMenuItem({ value }: { value: string | null | undefined }) {
  const url = webUrl(value);
  if (!url) return null;
  return (
    <MenuItem
      icon={<IconArrowUpRightFromSquare />}
      onClick={() => void openInBrowser(url).then((ok) => (ok ? undefined : toast("We couldn't open your browser", { description: "Copy the address and open it yourself.", tone: "error" })))}
    >
      Open {webHost(url)} in browser
    </MenuItem>
  );
}

/** "Copy email" and the like: copies the exact value and says so (nothing hidden, one-click copy). Nothing for a blank value. */
export function CopyMenuItem({ value, label }: { value: string | null | undefined; label: string }) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) return null;
  return (
    <MenuItem
      icon={<IconCopy />}
      onClick={() =>
        void copyText(text).then((ok) =>
          ok ? toast(`Copied ${label}`, { tone: "success" }) : toast("We couldn't copy that", { description: "Select the text and copy it instead.", tone: "error" }),
        )
      }
    >
      Copy {label}
    </MenuItem>
  );
}

/** Opens its menu on right-click (or long-press on touch) anywhere inside `children`. */
export function ContextMenu({ children, menu, className = "" }: { children: ReactNode; menu: ReactNode; className?: string }) {
  return (
    <BaseContext.Root>
      <BaseContext.Trigger className={className}>{children}</BaseContext.Trigger>
      <BaseContext.Portal>
        <BaseContext.Positioner className={layerClass} collisionPadding={8}>
          <BaseContext.Popup className={`${popupClass} min-w-44 p-1`}>{menu}</BaseContext.Popup>
        </BaseContext.Positioner>
      </BaseContext.Portal>
    </BaseContext.Root>
  );
}

export function MenuItem({
  children,
  onClick,
  disabled,
  tone = "default",
  shortcut,
  icon,
  closeOnClick = true,
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  tone?: "default" | "danger";
  shortcut?: ReactNode;
  icon?: ReactNode;
  closeOnClick?: boolean;
}) {
  return (
    <Base.Item
      onClick={onClick}
      disabled={disabled}
      closeOnClick={closeOnClick}
      className={`${itemClass} ${tone === "danger" ? "text-red data-[highlighted]:bg-red-soft" : ""}`}
    >
      {icon ? <span className="flex shrink-0 text-fg-3">{icon}</span> : null}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {shortcut ? <span className="ml-4 shrink-0 text-xs text-fg-2">{shortcut}</span> : null}
    </Base.Item>
  );
}

/** A menu row that navigates. */
export function MenuLink({ href, children, icon }: { href: string; children: ReactNode; icon?: ReactNode }) {
  return (
    <Base.LinkItem href={href} className={itemClass}>
      {icon ? <span className="flex shrink-0 text-fg-3">{icon}</span> : null}
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </Base.LinkItem>
  );
}

export function MenuSeparator() {
  return <Base.Separator className={separatorClass} />;
}

export function MenuGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Base.Group>
      <Base.GroupLabel className={groupLabelClass}>{label}</Base.GroupLabel>
      {children}
    </Base.Group>
  );
}
