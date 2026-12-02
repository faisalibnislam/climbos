"use client";

import { ContextMenu as BaseContext } from "@base-ui/react/context-menu";
import { Menu as Base } from "@base-ui/react/menu";
import { isValidElement, type ReactElement, type ReactNode } from "react";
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
 * A dropdown menu of actions. `trigger` is any button element; it gets the
 * open state, ARIA and keyboard handling (arrows, type-ahead, Escape, focus return).
 */
export function DropdownMenu({
  trigger,
  children,
  side = "bottom",
  align = "start",
  className = "",
  tooltip,
}: {
  trigger: ReactElement;
  children: ReactNode;
  side?: Side;
  align?: Align;
  className?: string;
  /** The trigger's tooltip. Icon-only triggers get their aria-label by default; false for none. */
  tooltip?: ReactNode | false;
}) {
  const tip = tooltip === undefined ? triggerTooltip(trigger) : tooltip;
  const button = <Base.Trigger render={trigger} />;
  return (
    <Base.Root modal={false}>
      {tip ? (
        <Tooltip content={tip} className="inline-flex shrink-0">
          {button}
        </Tooltip>
      ) : (
        button
      )}
      <Base.Portal>
        <Base.Positioner className={layerClass} side={side} align={align} sideOffset={4} collisionPadding={8}>
          <Base.Popup className={`${popupClass} min-w-44 max-w-[min(20rem,var(--available-width))] p-1 ${className}`}>{children}</Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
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
