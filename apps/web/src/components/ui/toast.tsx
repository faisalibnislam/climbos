"use client";

import { Toast } from "@base-ui/react/toast";
import type { ReactNode } from "react";
import { Alert, Check, Close } from "./glyphs";

export type ToastTone = "neutral" | "success" | "error";

/** One app-wide manager, so `toast()` works from any client code, inside or outside React. */
const manager = Toast.createToastManager();

/** Shows a small message in the corner. Replaces `alert()`. */
export function toast(title: ReactNode, options: { description?: ReactNode; tone?: ToastTone; timeout?: number } = {}) {
  return manager.add({ title, description: options.description, type: options.tone ?? "neutral", timeout: options.timeout ?? (options.tone === "error" ? 8000 : 5000) });
}

export function ToastProvider({ children }: { children: ReactNode }) {
  return (
    <Toast.Provider toastManager={manager} limit={3}>
      {children}
      <Toast.Portal>
        <Toast.Viewport className="fixed bottom-4 right-4 z-[80] flex w-[calc(100vw-2rem)] max-w-sm flex-col-reverse gap-2 outline-none sm:bottom-6 sm:right-6">
          <ToastList />
        </Toast.Viewport>
      </Toast.Portal>
    </Toast.Provider>
  );
}

function ToastList() {
  const { toasts } = Toast.useToastManager();
  return toasts.map((t) => (
    <Toast.Root
      key={t.id}
      toast={t}
      className="relative flex w-full items-start gap-2.5 rounded-control border border-line bg-surface py-2.5 pl-3 pr-9 text-fg shadow-md transition-[opacity,translate] duration-200 ease-[var(--ease)] data-[starting-style]:translate-y-2 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0 data-[limited]:opacity-0"
    >
      {t.type === "error" ? (
        <Alert className="mt-px size-4 shrink-0 text-red" />
      ) : t.type === "success" ? (
        <Check className="mt-px size-4 shrink-0 text-sage" />
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <Toast.Title className="text-[13px] font-medium leading-snug" />
        <Toast.Description className="text-xs leading-snug text-fg-2 empty:hidden" />
      </div>
      <Toast.Close aria-label="Dismiss" className="absolute right-1.5 top-1.5 grid size-6 place-items-center rounded-chip text-fg-3 hover:bg-hover hover:text-fg">
        <Close className="size-3.5" />
      </Toast.Close>
    </Toast.Root>
  ));
}
