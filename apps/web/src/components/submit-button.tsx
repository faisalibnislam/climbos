"use client";

import type { ComponentProps, ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { buttonClass, type ButtonVariant, type ControlSize } from "./ui/styles";
import { Spinner } from "./ui/spinner";

/**
 * The submit button of a form, with a pending state from `useFormStatus()`.
 * Works in an ActionForm and in a plain server-component `<form action>`.
 *
 * While the form is sending it is disabled (so it can't be sent twice, also
 * not with Enter), keeps its colour and label, and shows a spinner: in place
 * of `icon` when there is one, so the width stays the same, or on the left.
 * `pendingLabel` swaps the label when the wait needs explaining.
 */
export function SubmitButton({
  children,
  icon,
  pendingLabel,
  variant = "primary",
  size = "md",
  className = "",
  disabled,
  pending: forced,
  ...props
}: Omit<ComponentProps<"button">, "type"> & {
  icon?: ReactNode;
  pendingLabel?: ReactNode;
  variant?: ButtonVariant;
  size?: ControlSize;
  /** Force the pending look (for a button outside its form's status). */
  pending?: boolean;
}) {
  const status = useFormStatus();
  const pending = forced ?? status.pending;
  return (
    <button
      type="submit"
      {...props}
      disabled={disabled || pending}
      aria-busy={pending || undefined}
      data-pending={pending || undefined}
      className={buttonClass(variant, size, className)}
    >
      {pending ? <Spinner /> : icon}
      {pending && pendingLabel ? pendingLabel : children}
    </button>
  );
}
