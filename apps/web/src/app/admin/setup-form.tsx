"use client";

import { useState, type ReactNode } from "react";
import type { SetupState } from "@/app/admin-setup-actions";
import { useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Button, ErrorText, inputClass, type ConfirmOptions } from "@/components/ui";
import { useFormConfirm } from "./action-form";

type Variant = "primary" | "secondary" | "ghost" | "danger";

/** A read-only field with a Copy button, for a key or secret shown once. */
export function CopyField({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }
  return (
    <div className="flex gap-2">
      <input readOnly aria-label={label} value={value} className={`${inputClass} font-mono text-meta`} onFocus={(e) => e.currentTarget.select()} />
      <Button type="button" variant="secondary" onClick={copy}>{copied ? "Copied" : "Copy"}</Button>
    </div>
  );
}

/**
 * A form wired to a staff setup action, with pending, error and success
 * states, and a copy box when the action hands back a secret (shown once).
 */
export function SetupForm({
  action,
  children,
  submit,
  pending: pendingLabel,
  variant = "primary",
  size = "md",
  confirm,
  inline = false,
  className = "",
}: {
  action: (state: SetupState, fd: FormData) => Promise<SetupState>;
  children?: ReactNode;
  submit: ReactNode;
  pending?: string;
  variant?: Variant;
  size?: "sm" | "md";
  /** Ask before submitting: a "Question? What happens." string, or full dialog options. */
  confirm?: string | ConfirmOptions;
  inline?: boolean;
  className?: string;
}) {
  const onSubmit = useFormConfirm(confirm, variant, submit);
  // Keeps what was typed when the action fails (see components/action-form).
  const { state, form } = useActionForm<SetupState>(action, { onSubmit });
  return (
    <div className={`flex flex-col gap-2 ${inline ? "items-end" : ""} ${className}`}>
      <form
        {...form}
        className={inline ? "flex flex-wrap items-center justify-end gap-2" : "flex flex-col gap-4"}
      >
        {children}
        {inline ? null : <ErrorText>{state?.error}</ErrorText>}
        <SubmitButton variant={variant} size={size} pendingLabel={pendingLabel} className={inline ? "" : "self-start"}>
          {submit}
        </SubmitButton>
      </form>
      {inline && state?.error ? <span role="alert" className="text-right text-meta text-red">{state.error}</span> : null}
      {state?.ok && !state.error && !state.secret ? <span role="status" className="text-meta text-sage">{state.ok}</span> : null}
      {state?.secret ? (
        <div className="flex w-full flex-col gap-2 rounded-control bg-lime-soft p-3">
          {state.ok ? <p className="text-meta text-sage">{state.ok}</p> : null}
          <CopyField value={state.secret} label="Secret" />
        </div>
      ) : null}
    </div>
  );
}
