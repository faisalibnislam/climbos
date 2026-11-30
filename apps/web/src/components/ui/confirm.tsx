"use client";

import { AlertDialog } from "@base-ui/react/alert-dialog";
import { createContext, useCallback, useContext, useRef, useState, type FormEvent, type ReactNode } from "react";
import { buttonClass } from "./styles";

export type ConfirmOptions = {
  /** A short question: "Delete this workspace?" */
  title: ReactNode;
  /** Exactly what will happen, in plain words. */
  body?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Red confirm button, for anything that deletes, erases or can't be undone. */
  destructive?: boolean;
};

export const dialogBackdropClass =
  "fixed inset-0 z-[70] bg-black/25 transition-opacity duration-150 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0";
export const dialogPopupClass =
  "fixed left-1/2 top-[max(12vh,1rem)] z-[70] w-[calc(100vw-2rem)] max-w-md -translate-x-1/2 rounded-panel border border-line bg-surface p-5 text-fg shadow-lg outline-none transition-[opacity,scale] duration-150 ease-[var(--ease)] data-[starting-style]:scale-[0.97] data-[starting-style]:opacity-0 data-[ending-style]:scale-[0.97] data-[ending-style]:opacity-0";

/** A controlled confirmation dialog. Most code should use `useConfirm()` instead. */
export function ConfirmDialog({
  open,
  onOpenChange,
  onConfirm,
  title,
  body,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  destructive = false,
}: ConfirmOptions & { open: boolean; onOpenChange: (open: boolean) => void; onConfirm: () => void }) {
  return (
    <AlertDialog.Root open={open} onOpenChange={(o) => onOpenChange(o)}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className={dialogBackdropClass} />
        <AlertDialog.Popup className={dialogPopupClass}>
          <AlertDialog.Title className="text-[15px] font-semibold leading-snug">{title}</AlertDialog.Title>
          {body ? <AlertDialog.Description className="mt-1.5 text-[13px] leading-relaxed text-fg-2">{body}</AlertDialog.Description> : null}
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <AlertDialog.Close className={buttonClass("secondary")}>{cancelLabel}</AlertDialog.Close>
            <button
              type="button"
              autoFocus={!destructive}
              className={buttonClass(destructive ? "destructive" : "primary")}
              onClick={() => {
                onConfirm();
                onOpenChange(false);
              }}
            >
              {confirmLabel}
            </button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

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
