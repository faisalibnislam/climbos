"use client";

import { NumberField } from "@base-ui/react/number-field";
import { controlHeight, type ControlSize } from "./styles";
import { IconMinus, IconPlus } from "@/components/icons";

function toNumber(v: number | string | null | undefined): number | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * A number field without the browser's spinner arrows. Up/Down step by `step`
 * (Shift for 10×), and `stepper` adds − and + buttons. Posts the plain number
 * (no grouping commas) under `name`.
 */
export function NumberInput({
  name,
  defaultValue,
  value,
  onValueChange,
  min,
  max,
  step = 1,
  required,
  disabled,
  placeholder,
  stepper = false,
  size = "md",
  id,
  form,
  className = "",
  inputClassName = "",
  "aria-label": ariaLabel,
  "aria-describedby": ariaDescribedBy,
}: {
  name?: string;
  defaultValue?: number | string | null;
  value?: number | string | null;
  onValueChange?: (value: number | null) => void;
  min?: number;
  max?: number;
  step?: number | "any";
  required?: boolean;
  disabled?: boolean;
  placeholder?: string;
  stepper?: boolean;
  size?: ControlSize;
  id?: string;
  form?: string;
  className?: string;
  inputClassName?: string;
  "aria-label"?: string;
  "aria-describedby"?: string;
}) {
  const stepNum = step === "any" ? undefined : step;
  const decimals = typeof stepNum === "number" && !Number.isInteger(stepNum) ? String(stepNum).split(".")[1]!.length : 0;
  return (
    <NumberField.Root
      name={name}
      id={id}
      form={form}
      defaultValue={toNumber(defaultValue) ?? undefined}
      value={toNumber(value)}
      onValueChange={(v) => onValueChange?.(v)}
      min={min}
      max={max}
      step={step}
      required={required}
      disabled={disabled}
      format={{ useGrouping: false, maximumFractionDigits: step === "any" ? 10 : Math.max(decimals, 6) }}
      className={`min-w-0 ${className}`}
      data-ui-control=""
    >
      <NumberField.Group
        className={`flex w-full items-center rounded-control border border-line-2 bg-surface hover:border-line-3 focus-within:border-sage focus-within:ring-[3px] focus-within:ring-sage/20 data-[disabled]:opacity-55 ${controlHeight[size]}`}
      >
        {stepper ? (
          <NumberField.Decrement aria-label="Decrease" className="ml-1 grid size-6 shrink-0 place-items-center rounded-chip text-fg-3 hover:bg-hover hover:text-fg disabled:opacity-40">
            <IconMinus className="size-3.5" />
          </NumberField.Decrement>
        ) : null}
        <NumberField.Input
          placeholder={placeholder}
          aria-label={ariaLabel}
          aria-describedby={ariaDescribedBy}
          data-ui-trigger=""
          className={`tnum h-full min-w-0 flex-1 rounded-control bg-transparent text-fg placeholder:text-fg-3 focus:outline-none ${stepper ? "px-1 text-center" : size === "sm" ? "px-2.5" : "px-3"} ${inputClassName}`}
        />
        {stepper ? (
          <NumberField.Increment aria-label="Increase" className="mr-1 grid size-6 shrink-0 place-items-center rounded-chip text-fg-3 hover:bg-hover hover:text-fg disabled:opacity-40">
            <IconPlus className="size-3.5" />
          </NumberField.Increment>
        ) : null}
      </NumberField.Group>
    </NumberField.Root>
  );
}
