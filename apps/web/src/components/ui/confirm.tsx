"use client";

import { createContext, lazy, Suspense, useCallback, useContext, useRef, useState, type FormEvent, type ReactNode } from "react";

// The dialog itself (Base UI AlertDialog) loads the first time something asks.
const ConfirmDialog = lazy(() => import("./confirm-dialog").then((m) => ({ default: m.ConfirmDialog })));

export type ConfirmOptions = {
  /** A short question: "Delete this workspace?" */
  title: ReactNode;
  /** Exactly what will happen, in plain words. */
  body?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Red confirm button, for anything that deletes, erases or can't be undone. */
  destructive?: boolean;
  /** A count the person types before the confirm button works (lib/typed-count.ts), for large bulk actions. */
  typeToConfirm?: string | null;
};

type Ask = (options: ConfirmOptions) => Promise<boolean>;
const ConfirmContext = createContext<Ask | null>(null);

/** Mount once (in UIProvider). Renders the one dialog that `useConfirm()` drives. */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ options: ConfirmOptions; open: boolean } | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);

  const ask = useCallback<Ask>((options) => {
    resolver.current?.(false);
    setState({ options, open: true });
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  const settle = (ok: boolean) => {
    resolver.current?.(ok);
    resolver.current = null;
  };

  return (
    <ConfirmContext.Provider value={ask}>
      {children}
      {state ? (
        <Suspense fallback={null}>
          <ConfirmDialog
            {...state.options}
            open={state.open}
            onConfirm={() => settle(true)}
            onOpenChange={(open) => {
              if (!open) {
                settle(false);
                setState((s) => (s ? { ...s, open: false } : s));
              }
            }}
          />
        </Suspense>
      ) : null}
    </ConfirmContext.Provider>
  );
}

/**
 * Replaces `window.confirm`: `if (!(await confirm({ title, body, destructive: true }))) return;`
 * Resolves true when confirmed, false when cancelled, dismissed or Escape is pressed.
 */
export function useConfirm(): Ask {
  const ask = useContext(ConfirmContext);
  if (!ask) throw new Error("useConfirm needs <UIProvider> (or <ConfirmProvider>) above it.");
  return ask;
}

/**
 * An onSubmit handler that asks first and only lets the form submit (and its
 * server action run) after a yes. The submitter button is kept, so its
 * name/value still post. Pass `null` to skip asking.
 */
export function useConfirmSubmit(options: ConfirmOptions | null | undefined) {
  const ask = useConfirm();
  const approved = useRef(false);
  return useCallback(
    (e: FormEvent<HTMLFormElement>) => {
      if (!options) return;
      if (approved.current) {
        approved.current = false;
        return;
      }
      e.preventDefault();
      const form = e.currentTarget;
      const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLElement | null;
      void ask(options).then((ok) => {
        if (!ok) return;
        approved.current = true;
        form.requestSubmit(submitter instanceof HTMLButtonElement || submitter instanceof HTMLInputElement ? submitter : undefined);
      });
    },
    [ask, options],
  );
}
