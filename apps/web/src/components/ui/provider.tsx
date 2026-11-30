"use client";

import type { ReactNode } from "react";
import { ConfirmProvider } from "./confirm";
import { FormValidation } from "./form-validation";
import { ToastProvider } from "./toast";

/**
 * App-wide UI plumbing: toasts, `useConfirm()` and inline form validation.
 * Mounted once in the root layout; the toast stack and the dialog load on
 * first use, so this adds little to every page.
 */
export function UIProvider({ children }: { children: ReactNode }) {
  return (
    <ToastProvider>
      <ConfirmProvider>
        {children}
        <FormValidation />
      </ConfirmProvider>
    </ToastProvider>
  );
}
