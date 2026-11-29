"use client";

import { useActionState, type ReactNode } from "react";
import type { FormState } from "@/app/actions";
import { Button, ErrorText } from "@/components/ui";

type Variant = "primary" | "secondary" | "ghost" | "danger" | "dark";

/**
 * A form wired to an admin server action, with pending, error and success
 * states. `inline` lays the fields and button out in a row for table rows.
 */
export function ActionForm({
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
  action: (state: FormState, fd: FormData) => Promise<FormState>;
  children?: ReactNode;
  submit: ReactNode;
  pending?: string;
  variant?: Variant;
  size?: "sm" | "md";
  confirm?: string;
  inline?: boolean;
  className?: string;
}) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(action, undefined);
  return (
    <form
      action={formAction}
      onSubmit={(e) => {
        if (confirm && !window.confirm(confirm)) e.preventDefault();
      }}
      className={inline ? `flex flex-wrap items-center justify-end gap-2 ${className}` : `flex flex-col gap-3 ${className}`}
    >
      {children}
      {inline ? null : <ErrorText>{state?.error}</ErrorText>}
      <Button type="submit" variant={variant} size={size} disabled={pending}>
        {pending ? (pendingLabel ?? "Saving…") : submit}
      </Button>
      {inline && state?.error ? <span role="alert" className="basis-full text-right text-xs text-red">{state.error}</span> : null}
      {state?.ok && !state.error ? (
        <span role="status" className={inline ? "basis-full text-right text-xs text-sage" : "text-xs text-sage"}>
          {state.ok}
        </span>
      ) : null}
    </form>
  );
}
