"use client";

import type { RefObject } from "react";

/**
 * The form-facing half of a custom control: a visually hidden text input that
 * carries the value under `name`. Unlike type="hidden" it still takes part in
 * `required` validation; when the browser focuses it to report a problem,
 * focus moves to the visible control (`focusTarget`).
 */
export function HiddenValue({
  name,
  value,
  required,
  disabled,
  form,
  focusTarget,
  missingMessage,
}: {
  name?: string;
  value: string;
  required?: boolean;
  disabled?: boolean;
  form?: string;
  focusTarget?: RefObject<HTMLElement | null>;
  /** What to say when `required` and empty, e.g. "Pick a date." */
  missingMessage?: string;
}) {
  if (!name && !required) return null;
  return (
    <input
      name={name}
      value={value}
      onChange={() => {}}
      required={required}
      disabled={disabled}
      form={form}
      tabIndex={-1}
      aria-hidden="true"
      data-missing-message={missingMessage}
      onFocus={() => focusTarget?.current?.focus()}
      className="pointer-events-none absolute bottom-0 left-2 size-px opacity-0"
    />
  );
}
