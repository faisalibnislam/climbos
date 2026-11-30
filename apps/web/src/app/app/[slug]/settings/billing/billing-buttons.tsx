"use client";

import type { ReactNode } from "react";
import { openPortal, startCheckout, type BillingState } from "@/app/billing-actions";
import { useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { ErrorText } from "@/components/ui";

type Variant = "primary" | "secondary";

/** Starts a Polar checkout for a plan or a credit pack. */
export function CheckoutButton({
  slug,
  kind,
  item,
  children,
  variant = "primary",
  disabled = false,
}: {
  slug: string;
  kind: "plan" | "pack";
  item: string;
  children: ReactNode;
  variant?: Variant;
  disabled?: boolean;
}) {
  const { state, form } = useActionForm<BillingState>(startCheckout);
  return (
    <form {...form} className="flex flex-col gap-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="item" value={item} />
      <SubmitButton variant={variant} disabled={disabled} className="w-full">
        {children}
      </SubmitButton>
      <ErrorText>{state?.error}</ErrorText>
    </form>
  );
}

/** Opens Polar's customer portal. */
export function PortalButton({ slug, disabled = false }: { slug: string; disabled?: boolean }) {
  const { state, form } = useActionForm<BillingState>(openPortal);
  return (
    <form {...form} className="flex flex-col gap-2">
      <input type="hidden" name="slug" value={slug} />
      <SubmitButton variant="secondary" disabled={disabled}>
        Manage subscription
      </SubmitButton>
      <ErrorText>{state?.error}</ErrorText>
    </form>
  );
}
