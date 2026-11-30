"use client";

import { Slider as Base } from "@base-ui/react/slider";

/** A climbOS range slider (replaces type="range"). Arrow keys step, Page Up/Down step by 10×, Home/End jump to the ends. */
export function Slider({
  value,
  defaultValue,
  onValueChange,
  min = 0,
  max = 100,
  step = 1,
  name,
  disabled,
  className = "",
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
}: {
  value?: number;
  defaultValue?: number;
  onValueChange?: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  name?: string;
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
}) {
  return (
    <Base.Root
      value={value}
      defaultValue={defaultValue}
      onValueChange={(v) => onValueChange?.(Array.isArray(v) ? (v[0] as number) : (v as number))}
      min={min}
      max={max}
      step={step}
      name={name}
      disabled={disabled}
      className={`w-full ${className}`}
    >
      <Base.Control className="flex h-5 w-full touch-none select-none items-center">
        <Base.Track className="relative h-1.5 w-full rounded-full bg-hover">
          <Base.Indicator className="rounded-full bg-leaf" />
          <Base.Thumb
            aria-label={ariaLabel}
            aria-labelledby={ariaLabelledBy}
            className="size-4 rounded-full border border-line-3 bg-surface shadow-sm outline-none transition-shadow duration-100 hover:border-fg-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-sage data-[dragging]:ring-[3px] data-[dragging]:ring-sage/20 data-[disabled]:opacity-50"
          />
        </Base.Track>
      </Base.Control>
    </Base.Root>
  );
}
