"use client";

import { useActionState, useMemo, type ReactNode } from "react";
import type { FormState } from "@/app/actions";
import { Button, ErrorText, useConfirmSubmit, type ConfirmOptions } from "@/components/ui";

type Variant = "primary" | "secondary" | "ghost" | "danger" | "dark";

/**
 * Turns the `confirm` prop into dialog options. A string such as
 * "Remove x? People keep their account." becomes the question as the title
 * and the rest as the body; the submit text becomes the confirm button.
 */
export function confirmOptionsFrom(
  confirm: string | ConfirmOptions | undefined,
  variant: Variant,
  submit: ReactNode,
): ConfirmOptions | null {
  if (!confirm) return null;
  const confirmLabel = typeof submit === "string" ? submit : undefined;
  if (typeof confirm !== "string") return { confirmLabel, ...confirm };
  const split = confirm.indexOf("? ");
  const title = split === -1 ? confirm : confirm.slice(0, split + 1);
  const body = split === -1 ? undefined : confirm.slice(split + 2).trim() || undefined;
  const destructive = variant === "danger" || /\b(delete|remove|revoke|erase)/i.test(confirm);
  return { title, body, confirmLabel, destructive };
}

/** The onSubmit handler for a form with a `confirm` prop (string or options). */
export function useFormConfirm(confirm: string | ConfirmOptions | undefined, variant: Variant, submit: ReactNode) {
  const submitText = typeof submit === "string" ? submit : undefined;
  const options = useMemo(() => confirmOptionsFrom(confirm, variant, submitText), [confirm, variant, submitText]);
  return useConfirmSubmit(options);
}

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
  /** Ask before submitting: a "Question? What happens." string, or full dialog options. */
  confirm?: string | ConfirmOptions;
  inline?: boolean;
  className?: string;
}) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(action, undefined);
  const onSubmit = useFormConfirm(confirm, variant, submit);
  return (
    <form
      action={formAction}
      onSubmit={onSubmit}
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
