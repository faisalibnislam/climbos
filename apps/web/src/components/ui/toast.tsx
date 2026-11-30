"use client";

import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";

export type ToastTone = "neutral" | "success" | "error";
export type ToastInput = { title: ReactNode; description?: ReactNode; type: ToastTone; timeout: number };

// toast() works from any client code. The stack itself (toast-host.tsx, Base UI
// Toast) loads the first time a toast is shown, so pages don't ship it up front.
let deliver: ((t: ToastInput) => void) | null = null;
const waiting: ToastInput[] = [];
const wakeHost = new Set<() => void>();

/** Called by the host when it mounts; returns a cleanup for unmount. */
export function attachToastHost(add: (t: ToastInput) => void) {
  deliver = add;
  waiting.splice(0).forEach(add);
  return () => {
    if (deliver === add) deliver = null;
  };
}

/** Shows a small message in the corner. Replaces `alert()`. */
export function toast(title: ReactNode, options: { description?: ReactNode; tone?: ToastTone; timeout?: number } = {}) {
  const t: ToastInput = { title, description: options.description, type: options.tone ?? "neutral", timeout: options.timeout ?? (options.tone === "error" ? 8000 : 5000) };
  if (deliver) deliver(t);
  else {
    waiting.push(t);
    wakeHost.forEach((wake) => wake());
  }
}

const ToastHost = lazy(() => import("./toast-host"));

export function ToastProvider({ children }: { children: ReactNode }) {
  const [active, setActive] = useState(false);
  useEffect(() => {
    const wake = () => setActive(true);
    wakeHost.add(wake);
    if (waiting.length) wake();
    return () => {
      wakeHost.delete(wake);
    };
  }, []);
  return (
    <>
      {children}
      {active ? (
        <Suspense fallback={null}>
          <ToastHost />
        </Suspense>
      ) : null}
    </>
  );
}
