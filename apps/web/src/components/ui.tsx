import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { buttonClass, type ButtonVariant, type ControlSize } from "./ui/styles";
import { Tooltip } from "./ui/tooltip";

/** The v1 mark with the wordmark set in text, so it follows light and dark mode. */
// The wordmark artwork is 16852 × 2893; `size` is its height in pixels.
const LOGO_RATIO = 16852 / 2893;

export function Logo({ href = "/", size = 20 }: { href?: string; size?: number }) {
  const width = Math.round(size * LOGO_RATIO);
  return (
    <Link href={href} aria-label="climbOS home" className="inline-flex items-center rounded-chip transition-opacity duration-150 hover:opacity-80">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand/climbos-logo.svg" alt="climbOS" width={width} height={size} className="dark:hidden" />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand/climbos-logo-dark.svg" alt="climbOS" width={width} height={size} className="hidden dark:block" />
    </Link>
  );
}

export { buttonClass, inputClass, textareaClass, segmentListClass, segmentItemClass, segmentActiveClass } from "./ui/styles";
type Variant = ButtonVariant;
type Size = ControlSize;

export function Button({ variant = "primary", size = "md", className = "", ...props }: ComponentProps<"button"> & { variant?: Variant; size?: Size }) {
  return <button className={buttonClass(variant, size, className)} {...props} />;
}

export function ButtonLink({ href, children, variant = "primary", size = "md", className = "" }: { href: string; children: ReactNode; variant?: Variant; size?: Size; className?: string }) {
  return (
    <Link href={href} className={buttonClass(variant, size, className)}>
      {children}
    </Link>
  );
}

/**
 * A labelled field. `error` shows a server-side message; the empty
 * `data-field-error` slot is where FormValidation writes browser-check
 * messages. Don't put a FileDrop inside (it has its own label).
 */
export function Field({ label, hint, error, children, className = "" }: { label: ReactNode; hint?: ReactNode; error?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={`flex min-w-0 flex-col gap-1.5 ${className}`} data-field="">
      <span className="text-[13px] font-medium text-fg">{label}</span>
      {children}
      {error ? <span role="alert" className="text-xs text-red">{error}</span> : <span data-field-error="" role="alert" hidden className="text-xs text-red" />}
      {hint ? <span className="text-xs text-fg-3">{hint}</span> : null}
    </label>
  );
}

export function Card({ children, className = "", interactive = false }: { children: ReactNode; className?: string; interactive?: boolean }) {
  return (
    <section
      className={`rounded-card border border-line bg-surface ${interactive ? "hover:-translate-y-px hover:border-line-3 hover:shadow-sm" : ""} ${className}`}
    >
      {children}
    </section>
  );
}

export function Eyebrow({ children }: { children: ReactNode }) {
  return <p className="text-xs font-medium text-fg-3">{children}</p>;
}

type Tone = "neutral" | "good" | "warn" | "bad" | "info";
const tones: Record<Tone, string> = {
  neutral: "bg-hover text-fg-2",
  good: "bg-lime-soft text-sage",
  warn: "bg-amber-soft text-amber",
  bad: "bg-red-soft text-red",
  info: "bg-blue-soft text-blue",
};

export function Pill({ children, tone = "neutral" }: { children: ReactNode; tone?: Tone }) {
  return <span className={`inline-flex h-5 w-fit shrink-0 items-center gap-1 rounded-chip px-1.5 text-xs font-medium ${tones[tone]}`}>{children}</span>;
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded-tiny border border-line-2 bg-surface px-1 font-mono text-[10px] text-fg-3">{children}</kbd>;
}

export function ErrorText({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <p role="alert" className="rounded-control bg-red-soft px-3 py-2 text-[13px] text-red">
      {children}
    </p>
  );
}

export function EmptyState({ icon, title, body, action }: { icon: ReactNode; title: string; body: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
      <div className="mb-1 grid size-10 place-items-center rounded-control border border-line bg-surface-2 text-fg-3">{icon}</div>
      <h3 className="text-[15px]">{title}</h3>
      <p className="max-w-sm text-[13px] text-fg-2">{body}</p>
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

/** A small "?" that explains a term on hover or focus. */
export function InfoTip({ children, label = "What does this mean?", side = "top" }: { children: ReactNode; label?: string; side?: "top" | "bottom" }) {
  return (
    <span className="inline-flex align-middle">
      <Tooltip content={children} side={side} delay={150}>
        <button
          type="button"
          aria-label={label}
          className="grid size-4 place-items-center rounded-full border border-line-2 text-[10px] font-semibold leading-none text-fg-3 hover:border-line-3 hover:text-fg"
        >
          ?
        </button>
      </Tooltip>
    </span>
  );
}

/** One plain card for anything that isn't available yet. */
export function ComingSoon({ title, body, items, className = "" }: { title: string; body?: ReactNode; items?: string[]; className?: string }) {
  return (
    <section className={`rounded-card border border-dashed border-line-2 bg-surface-2 p-4 ${className}`}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-[14px]">{title}</h3>
        <Pill>Coming soon</Pill>
      </div>
      {body ? <p className="mt-1 text-[13px] text-fg-2">{body}</p> : null}
      {items?.length ? (
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {items.map((i) => (
            <li key={i} className="rounded-chip border border-line px-1.5 py-0.5 text-xs text-fg-2">
              {i}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

// The climbOS control set (components/ui/). Native browser UI is not used in the app; see eslint.config.mjs.
export { Select, type SelectOption, type SelectGroup, type SelectProps } from "./ui/select";
export { Combobox, matchesOption, normalizeSearch, type ComboboxOption } from "./ui/combobox";
export { TimeZoneCombobox } from "./ui/time-zone-combobox";
export { DropdownMenu, ContextMenu, MenuItem, MenuLink, MenuSeparator, MenuGroup } from "./ui/menu";
export { DatePicker, TimePicker, DateTimePicker, Calendar } from "./ui/date-picker";
export { Checkbox, RadioGroup, Radio, Switch } from "./ui/choices";
export { ConfirmDialog, ConfirmProvider, useConfirm, useConfirmSubmit, type ConfirmOptions } from "./ui/confirm";
export { toast, ToastProvider } from "./ui/toast";
export { Tooltip, TooltipProvider } from "./ui/tooltip";
export { Disclosure } from "./ui/disclosure";
export { Tabs } from "./ui/tabs";
export { Slider } from "./ui/slider";
export { ColorPicker, COLOR_SWATCHES } from "./ui/color-picker";
export { FileDrop } from "./ui/file-drop";
export { NumberInput } from "./ui/number-input";
export { FieldError } from "./ui/form-validation";
export { UIProvider } from "./ui/provider";
