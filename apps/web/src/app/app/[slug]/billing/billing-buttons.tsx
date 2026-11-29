"use client";

import { useActionState, type ReactNode } from "react";
import { openPortal, startCheckout, type BillingState } from "@/app/billing-actions";
import { Button, ErrorText } from "@/components/ui";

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
  const [state, action, pending] = useActionState<BillingState, FormData>(startCheckout, undefined);
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="item" value={item} />
      <Button type="submit" variant={variant} disabled={disabled || pending} className="w-full">
        {pending ? "Opening checkout…" : children}
      </Button>
      <ErrorText>{state?.error}</ErrorText>
    </form>
  );
}

/** Opens Polar's customer portal. */
export function PortalButton({ slug, disabled = false }: { slug: string; disabled?: boolean }) {
  const [state, action, pending] = useActionState<BillingState, FormData>(openPortal, undefined);
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="slug" value={slug} />
      <Button type="submit" variant="secondary" disabled={disabled || pending}>
        {pending ? "Opening…" : "Manage subscription"}
      </Button>
      <ErrorText>{state?.error}</ErrorText>
    </form>
  );
}
