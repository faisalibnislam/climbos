// Shared class strings for every climbOS control, so inputs, triggers, buttons
// and popups share one height, border, focus ring, radius and shadow.
// Radii come from the scale in globals.css: panel 12, card 10, control 8,
// chip 6, tiny 4.

/** sm 28px, md 32px (the app's default), lg 40px (public site, sign-in, onboarding, first-run calls to action). */
export type ControlSize = "sm" | "md" | "lg";

/** Height and text size shared by inputs, select triggers and buttons. */
export const controlHeight: Record<ControlSize, string> = { sm: "h-7 text-ui", md: "h-8 text-ui", lg: "h-10 text-ui" };

const fieldBase =
  "w-full rounded-control border border-line-2 bg-surface text-fg placeholder:text-fg-3 hover:border-line-3 disabled:cursor-not-allowed disabled:opacity-55";
// Fields: a sage border and a soft 3px sage ring instead of the outline.
const fieldFocus = "focus:border-sage focus:outline-none focus:ring-[3px] focus:ring-sage/20";

/** A text input. */
export const inputClass = `${controlHeight.md} px-3 ${fieldBase} ${fieldFocus}`;
/** A 40px text input, for the public site, sign-in and onboarding (beside lg buttons). */
export const inputLgClass = `${controlHeight.lg} px-3 ${fieldBase} ${fieldFocus}`;
/** A textarea: no resize grip (DESIGN: no native UI); give it rows or a min height. */
export const textareaClass = `min-h-20 resize-none py-2 text-ui px-3 ${fieldBase} ${fieldFocus}`;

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
    "focus-visible:border-sage focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-sage/20 data-[popup-open]:border-sage data-[popup-open]:ring-[3px] data-[popup-open]:ring-sage/20",
    "data-[disabled]:cursor-not-allowed data-[disabled]:opacity-55",
    extra,
  ].join(" ");
}

/** The chevron or icon at the right of a trigger. */
export const triggerIconClass = "size-4 shrink-0 text-fg-3 transition-transform duration-150 group-data-[popup-open]/trigger:text-fg-2";

/** Positioner layer: above the app, the sidebar sheet and dialogs opened earlier. */
export const layerClass = "z-[70] outline-none";

/**
 * Collision rules for a popover that opens from a trigger (Filters, date and colour pickers, bulk-bar panels).
 * Base UI's popover default may move a popup that is too tall for the space above or below to the
 * trigger's right-hand side; this keeps it under (or over) its trigger, nudged along the row to stay
 * inside the window, and lets it scroll within `var(--available-height)` instead.
 */
export const triggerCollision = { side: "flip", align: "shift", fallbackAxisSide: "none" } as const;

/** The floating surface shared by menus, selects, comboboxes, date pickers and popovers. */
export const popupClass = [
  "origin-[var(--transform-origin)] rounded-control border border-line bg-surface text-fg shadow-md outline-none",
  // Grows from its trigger: 160ms in, 120ms out, on the ease-out curve.
  "transition-[opacity,scale] duration-(--dur-pop) ease-out data-[ending-style]:duration-(--dur-pop-out)",
  "data-[starting-style]:scale-[0.97] data-[starting-style]:opacity-0 data-[ending-style]:scale-[0.97] data-[ending-style]:opacity-0",
].join(" ");

/** A row inside a list popup (select option, menu item). */
export const itemClass = [
  "relative flex min-h-8 cursor-default select-none items-center gap-2 rounded-chip px-2 py-1.5 text-ui leading-tight text-fg outline-none",
  "data-[highlighted]:bg-hover data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45",
].join(" ");

/** Small muted heading inside a list popup. */
export const groupLabelClass = "px-2 pb-1 pt-2 text-caption text-fg-2";

export const separatorClass = "mx-1 my-1 h-px bg-line";

/** The little box shared by checkboxes and radios. */
export const tickBoxBase =
  "inline-grid shrink-0 place-items-center border border-line-3 bg-surface text-lime-ink shadow-xs transition-colors duration-100 hover:border-fg-3 data-[checked]:border-leaf data-[checked]:bg-lime data-[indeterminate]:border-leaf data-[indeterminate]:bg-lime data-[disabled]:cursor-not-allowed data-[disabled]:bg-hover data-[disabled]:opacity-60";

/** `dark` is retired (DESIGN.md Buttons): use `secondary`. */
export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "destructive";

// Press: scale(0.97) in 120ms on the ease-out curve (globals.css). Disabled: 45%
// of the button's own colour, no shadow. Pending (SubmitButton): disabled but
// at full colour, with a spinner.
const buttonBase =
  "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-control font-medium select-none active:scale-[0.97] disabled:pointer-events-none disabled:cursor-not-allowed [&:disabled:not([data-pending])]:opacity-45 disabled:shadow-none data-[pending]:cursor-progress aria-disabled:pointer-events-none aria-disabled:opacity-45";
const buttonSizes: Record<ControlSize, string> = { sm: `${controlHeight.sm} px-2.5`, md: `${controlHeight.md} px-3`, lg: `${controlHeight.lg} px-4` };
const buttonVariants: Record<ButtonVariant, string> = {
  primary: "bg-lime text-lime-ink hover:bg-lime-hover shadow-xs",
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
export const segmentListClass = "inline-flex w-fit gap-0.5 rounded-control border border-line bg-surface-2 p-0.5";
export const segmentItemClass =
  "flex h-7 items-center rounded-chip px-2.5 text-ui font-medium text-fg-2 hover:text-fg";
/** Classes for the active item when the segmented control is made of links. */
export const segmentActiveClass = "bg-surface text-fg shadow-sm ring-1 ring-line hover:bg-surface";
