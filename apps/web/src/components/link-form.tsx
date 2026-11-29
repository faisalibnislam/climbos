"use client";

import type { ComponentProps } from "react";

/**
 * A GET form that opens its address as a plain navigation. The connect
 * routes redirect to the provider's own approval page (a shop's Shopify
 * admin, a WordPress site, a Bluesky server), and the Content-Security-Policy
 * form-action rule would block a form submission redirecting to an address
 * it doesn't list. A navigation isn't a form submission, so it goes through.
 */
export function LinkForm({ action, children, ...rest }: Omit<ComponentProps<"form">, "action" | "method" | "onSubmit"> & { action: string }) {
  return (
    <form
      {...rest}
      action={action}
      method="get"
      onSubmit={(e) => {
        e.preventDefault();
        const qs = new URLSearchParams();
        for (const [k, v] of new FormData(e.currentTarget)) if (typeof v === "string" && v.trim()) qs.append(k, v.trim());
        // A full navigation on purpose: the route answers with a redirect to another site.
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination
        window.location.assign(`${action}?${qs}`);
      }}
    >
      {children}
    </form>
  );
}
