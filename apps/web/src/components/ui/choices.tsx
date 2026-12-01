"use client";

import { Checkbox as BaseCheckbox } from "@base-ui/react/checkbox";
import { Radio as BaseRadio } from "@base-ui/react/radio";
import { RadioGroup as BaseRadioGroup } from "@base-ui/react/radio-group";
import { Switch as BaseSwitch } from "@base-ui/react/switch";
import type { ReactNode } from "react";
import { tickBoxBase } from "./styles";
import { IconCheck, IconMinus } from "@/components/icons";

type CheckboxProps = {
  name?: string;
  /** Posted when ticked; "on" when left out, like a native checkbox. */
  value?: string;
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  indeterminate?: boolean;
  disabled?: boolean;
  required?: boolean;
  id?: string;
  form?: string;
  "aria-label"?: string;
  "aria-describedby"?: string;
  className?: string;
  /** With a label, renders the whole clickable row; without one, just the box for use inside your own <label>. */
  label?: ReactNode;
  description?: ReactNode;
};

/** A climbOS checkbox. Posts `name=value` in FormData through a hidden input when ticked. */
export function Checkbox({ label, description, className = "", value, ...props }: CheckboxProps) {
  const box = (
    <BaseCheckbox.Root
      {...props}
      value={value ?? "on"}
      className={`${tickBoxBase} size-4 rounded-tiny ${label ? "mt-px" : className}`}
    >
      <BaseCheckbox.Indicator className="flex data-[unchecked]:hidden" keepMounted={false}>
        {props.indeterminate ? <IconMinus className="size-3" strokeWidth={2} /> : <IconCheck className="size-3" strokeWidth={2} />}
      </BaseCheckbox.Indicator>
    </BaseCheckbox.Root>
  );
  if (!label) return box;
  return (
    <label className={`flex cursor-pointer items-start gap-2 text-[13px] text-fg has-[[data-disabled]]:cursor-not-allowed has-[[data-disabled]]:opacity-60 ${className}`}>
      {box}
      <span className="min-w-0">
        {label}
        {description ? <span className="block text-xs text-fg-2">{description}</span> : null}
      </span>
    </label>
  );
}

/**
 * A group of radios. Pass `options` for the plain list, or `children` made of
 * <Radio> items for custom layouts. The chosen value posts under `name`.
 */
export function RadioGroup({
  name,
  value,
  defaultValue,
  onValueChange,
  options,
  children,
  required,
  disabled,
  orientation = "vertical",
  className = "",
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
}: {
  name?: string;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  options?: { value: string; label: ReactNode; description?: ReactNode; disabled?: boolean }[];
  children?: ReactNode;
  required?: boolean;
  disabled?: boolean;
  orientation?: "vertical" | "horizontal";
  className?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
}) {
  return (
    <BaseRadioGroup
      name={name}
      value={value}
      defaultValue={defaultValue}
      onValueChange={(v) => onValueChange?.(v as string)}
      required={required}
      disabled={disabled}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      className={`flex ${orientation === "vertical" ? "flex-col gap-2" : "flex-wrap items-center gap-x-4 gap-y-2"} ${className}`}
    >
      {options?.map((o) => <Radio key={o.value} value={o.value} label={o.label} description={o.description} disabled={o.disabled} />)}
      {children}
    </BaseRadioGroup>
  );
}

/** One radio. With `label` it renders the clickable row; without, just the dot for your own label. */
export function Radio({
  value,
  label,
  description,
  disabled,
  className = "",
  "aria-label": ariaLabel,
}: {
  value: string;
  label?: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
}) {
  const dot = (
    <BaseRadio.Root value={value} disabled={disabled} aria-label={ariaLabel} className={`${tickBoxBase} size-4 rounded-full ${label ? "mt-px" : className}`}>
      <BaseRadio.Indicator className="size-1.5 rounded-full bg-lime-ink data-[unchecked]:hidden" />
    </BaseRadio.Root>
  );
  if (!label) return dot;
  return (
    <label className={`flex cursor-pointer items-start gap-2 text-[13px] text-fg has-[[data-disabled]]:cursor-not-allowed has-[[data-disabled]]:opacity-60 ${className}`}>
      {dot}
      <span className="min-w-0">
        {label}
        {description ? <span className="block text-xs text-fg-2">{description}</span> : null}
      </span>
    </label>
  );
}

/** An on/off switch for settings that apply straight away or post "on" when on. */
export function Switch({
  name,
  value,
  checked,
  defaultChecked,
  onCheckedChange,
  disabled,
  label,
  description,
  className = "",
  "aria-label": ariaLabel,
}: {
  name?: string;
  value?: string;
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  disabled?: boolean;
  label?: ReactNode;
  description?: ReactNode;
  className?: string;
  "aria-label"?: string;
}) {
  const sw = (
    <BaseSwitch.Root
      name={name}
      value={value}
      checked={checked}
      defaultChecked={defaultChecked}
      onCheckedChange={(c) => onCheckedChange?.(c)}
      disabled={disabled}
      aria-label={ariaLabel}
      className={`relative inline-flex h-[18px] w-8 shrink-0 items-center rounded-full border border-line-3 bg-press p-px outline-none transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-sage data-[checked]:border-leaf data-[checked]:bg-lime data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50 ${label ? "mt-px" : className}`}
    >
      <BaseSwitch.Thumb className="size-3.5 rounded-full bg-surface shadow-sm ring-1 ring-black/5 transition-transform duration-150 ease-[var(--ease)] data-[checked]:translate-x-3.5" />
    </BaseSwitch.Root>
  );
  if (!label) return sw;
  return (
    <label className={`flex cursor-pointer items-start gap-2.5 text-[13px] text-fg ${className}`}>
      {sw}
      <span className="min-w-0">
        {label}
        {description ? <span className="block text-xs text-fg-2">{description}</span> : null}
      </span>
    </label>
  );
}
