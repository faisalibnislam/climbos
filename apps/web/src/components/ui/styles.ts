// Shared class strings for every climbOS control, so inputs, triggers, buttons
// and popups share one height, border, focus ring, radius and shadow.
// Radii come from the scale in globals.css: panel 12, card 10, control 8,
// chip 6, tiny 4.

export type ControlSize = "sm" | "md";

/** Height and text size shared by inputs, select triggers and buttons. */
export const controlHeight: Record<ControlSize, string> = { sm: "h-7 text-[13px]", md: "h-8 text-[13px]" };

const fieldBase =
  "w-full rounded-control border border-line-2 bg-surface text-fg placeholder:text-fg-3 hover:border-line-3 disabled:cursor-not-allowed disabled:opacity-55";
const fieldFocus = "focus:border-leaf focus:outline-none focus:ring-2 focus:ring-leaf/25";

/** A text input. */
export const inputClass = `${controlHeight.md} px-3 ${fieldBase} ${fieldFocus}`;
export const textareaClass = `min-h-20 py-2 text-[13px] px-3 ${fieldBase} ${fieldFocus}`;

/**
 * A button that looks like an input and opens a popup (Select, DatePicker…).
 * Even padding, the value vertically centred, the icon 10px from the right.
 */
export function triggerClass(size: ControlSize = "md", extra = "") {
  return [
    "group/trigger inline-flex w-full min-w-0 cursor-default select-none items-center justify-between gap-2 text-left",
    controlHeight[size],
    size === "sm" ? "pl-2.5 pr-2" : "pl-3 pr-2.5",
    fieldBase,
    "focus-visible:border-leaf focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-leaf/25 data-[popup-open]:border-leaf data-[popup-open]:ring-2 data-[popup-open]:ring-leaf/25",
    "data-[disabled]:cursor-not-allowed data-[disabled]:opacity-55",
    extra,
  ].join(" ");
}

/** The chevron or icon at the right of a trigger. */
export const triggerIconClass = "size-4 shrink-0 text-fg-3 transition-transform duration-150 group-data-[popup-open]/trigger:text-fg-2";

/** Positioner layer: above the app, the sidebar sheet and dialogs opened earlier. */
export const layerClass = "z-[70] outline-none";

/** The floating surface shared by menus, selects, comboboxes, date pickers and popovers. */
export const popupClass = [
  "origin-[var(--transform-origin)] rounded-control border border-line bg-surface text-fg shadow-md outline-none",
  "transition-[opacity,scale] duration-[120ms] ease-[var(--ease)]",
  "data-[starting-style]:scale-[0.97] data-[starting-style]:opacity-0 data-[ending-style]:scale-[0.97] data-[ending-style]:opacity-0",
].join(" ");

/** A row inside a list popup (select option, menu item). */
export const itemClass = [
  "relative flex min-h-8 cursor-default select-none items-center gap-2 rounded-chip px-2 py-1.5 text-[13px] leading-tight text-fg outline-none",
  "data-[highlighted]:bg-hover data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45",
].join(" ");

/** Small muted heading inside a list popup. */
export const groupLabelClass = "px-2 pb-1 pt-2 text-[11px] font-medium text-fg-3";

export const separatorClass = "mx-1 my-1 h-px bg-line";

/** The little box shared by checkboxes and radios. */
export const tickBoxBase =
  "inline-grid shrink-0 place-items-center border border-line-3 bg-surface text-lime-ink shadow-xs outline-none transition-colors duration-100 hover:border-fg-3 focus-visible:ring-2 focus-visible:ring-leaf/40 data-[checked]:border-leaf data-[checked]:bg-lime data-[indeterminate]:border-leaf data-[indeterminate]:bg-lime data-[disabled]:cursor-not-allowed data-[disabled]:bg-hover data-[disabled]:opacity-60";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "destructive" | "dark";

const buttonBase =
  "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-control font-medium select-none active:translate-y-px disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-45 disabled:shadow-none disabled:saturate-50 aria-disabled:pointer-events-none aria-disabled:opacity-45";
const buttonSizes: Record<ControlSize, string> = { sm: `${controlHeight.sm} px-2.5`, md: `${controlHeight.md} px-3` };
const buttonVariants: Record<ButtonVariant, string> = {
  primary: "bg-lime text-lime-ink hover:bg-lime-hover shadow-xs",
  dark: "bg-fg text-shell hover:opacity-90 shadow-xs",
  secondary: "border border-line-2 bg-surface text-fg shadow-xs hover:border-line-3 hover:bg-surface-2",
  ghost: "text-fg-2 hover:bg-hover hover:text-fg",
  /** Quiet red outline, for a delete button that opens a confirmation. */
  danger: "border border-line-2 bg-surface text-red hover:bg-red-soft",
  /** Solid red, for the button that actually deletes (inside the confirmation). */
  destructive: "bg-red text-surface hover:opacity-90 shadow-xs",
};

export function buttonClass(variant: ButtonVariant = "primary", size: ControlSize = "md", extra = "") {
  return `${buttonBase} ${buttonSizes[size]} ${buttonVariants[variant]} ${extra}`;
}

/** Segmented control: the track and its items (Month / Week, What they say / What they do). */
export const segmentListClass = "inline-flex w-fit gap-0.5 rounded-control border border-line bg-hover p-0.5";
export const segmentItemClass =
  "flex h-7 items-center rounded-chip px-2.5 text-[13px] font-medium text-fg-2 outline-none hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-leaf/40";
/** Classes for the active item when the segmented control is made of links. */
export const segmentActiveClass = "bg-surface text-fg shadow-xs ring-1 ring-line-2 hover:bg-surface";
