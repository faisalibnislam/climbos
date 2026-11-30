"use client";

import { useActionState, useState, type ReactNode } from "react";
import type { SetupState } from "@/app/admin-setup-actions";
import { Button, ErrorText, inputClass, type ConfirmOptions } from "@/components/ui";
import { useFormConfirm } from "./action-form";

type Variant = "primary" | "secondary" | "ghost" | "danger" | "dark";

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
      <input readOnly aria-label={label} value={value} className={`${inputClass} font-mono text-xs`} onFocus={(e) => e.currentTarget.select()} />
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
  const [state, formAction, pending] = useActionState<SetupState, FormData>(action, undefined);
  const onSubmit = useFormConfirm(confirm, variant, submit);
  return (
    <div className={`flex flex-col gap-2 ${inline ? "items-end" : ""} ${className}`}>
      <form
        action={formAction}
        onSubmit={onSubmit}
        className={inline ? "flex flex-wrap items-center justify-end gap-2" : "flex flex-col gap-3"}
      >
        {children}
        {inline ? null : <ErrorText>{state?.error}</ErrorText>}
        <Button type="submit" variant={variant} size={size} disabled={pending} className={inline ? "" : "self-start"}>
          {pending ? (pendingLabel ?? "Saving…") : submit}
        </Button>
      </form>
      {inline && state?.error ? <span role="alert" className="text-right text-xs text-red">{state.error}</span> : null}
      {state?.ok && !state.error && !state.secret ? <span role="status" className="text-xs text-sage">{state.ok}</span> : null}
      {state?.secret ? (
        <div className="flex w-full flex-col gap-2 rounded-md bg-lime-soft p-3">
          {state.ok ? <p className="text-xs text-sage">{state.ok}</p> : null}
          <CopyField value={state.secret} label="Secret" />
        </div>
      ) : null}
    </div>
  );
}
