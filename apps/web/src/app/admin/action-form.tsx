"use client";

import { useMemo, type ReactNode } from "react";
import type { FormState } from "@/app/actions";
import { useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { ErrorText, useConfirmSubmit, type ConfirmOptions } from "@/components/ui";

type Variant = "primary" | "secondary" | "ghost" | "danger";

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
 * states. It keeps what was typed when the action returns an error. `inline` lays the fields and button out in a row for table rows.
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
  submitLabel,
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
  /** A fuller name for the submit button when several forms on a page share its text ("Save key"). */
  submitLabel?: string;
}) {
  const onSubmit = useFormConfirm(confirm, variant, submit);
  // Keeps what was typed when the action fails (see components/action-form).
  const { state, form } = useActionForm<FormState>(action, { onSubmit });
  return (
    <form
      {...form}
      className={inline ? `flex flex-wrap items-center justify-end gap-2 ${className}` : `flex flex-col gap-4 ${className}`}
    >
      {children}
      {inline ? null : <ErrorText>{state?.error}</ErrorText>}
      <SubmitButton variant={variant} size={size} pendingLabel={pendingLabel} aria-label={submitLabel} className={inline ? "" : "self-start"}>
        {submit}
      </SubmitButton>
      {inline && state?.error ? <span role="alert" className="basis-full text-right text-meta text-red">{state.error}</span> : null}
      {state?.ok && !state.error ? (
        <span role="status" className={inline ? "basis-full text-right text-meta text-sage" : "text-meta text-sage"}>
          {state.ok}
        </span>
      ) : null}
    </form>
  );
}
