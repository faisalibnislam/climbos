"use client";

import type { ReactNode } from "react";
import { ConfirmProvider } from "./confirm";
import { FormValidation } from "./form-validation";
import { ToastProvider } from "./toast";
import { TooltipProvider } from "./tooltip";

/** App-wide UI plumbing: tooltips, toasts, `useConfirm()` and inline form validation. Mounted once in the root layout. */
export function UIProvider({ children }: { children: ReactNode }) {
  return (
    <TooltipProvider>
      <ToastProvider>
        <ConfirmProvider>
          {children}
          <FormValidation />
        </ConfirmProvider>
      </ToastProvider>
    </TooltipProvider>
  );
}
