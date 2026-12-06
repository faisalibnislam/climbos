"use client";

// React side of lib/autosave.ts: a hook per setting, the small "Saving… /
// Saved / Couldn't save · Retry" status, and a text field that saves itself
// (after a pause in typing, and on blur). Every autosaver on the page is
// flushed when the page is hidden or left, and the browser warns before
// leaving while a change is unsaved.

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { IconCheck } from "@/components/icons";
import { ProgressBar } from "@/components/progress";
import { createAutosaver, type Autosaver, type AutosaveState, type SaveResult } from "@/lib/autosave";
import { inputClass, textareaClass } from "@/components/ui";

const live = new Set<Autosaver<never>>();
let listening = false;

function flushAll() {
  for (const s of live) void s.flush();
}

function listen() {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("beforeunload", (e) => {
    const dirty = [...live].some((s) => s.dirty());
    flushAll();
    if (dirty) e.preventDefault();
  });
  window.addEventListener("pagehide", flushAll);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushAll();
  });
}

export function useAutosave<V>({
  initial,
  save,
  validate,
  delay,
  equals,
  onExternalChange,
}: {
  initial: V;
  save: (value: V) => Promise<SaveResult>;
  validate?: (value: V) => string | null;
  delay?: number;
  /** For object values: when two values are the same (default Object.is). */
  equals?: (a: V, b: V) => boolean;
  /**
   * The stored value (`initial`) changed after a refresh while nothing here waits to be saved: show it. Without this
   * an accepted suggestion or an assistant edit stayed invisible until a reload (docs/action-results.md), and the
   * next edit saved the old value back over it.
   */
  onExternalChange?: (value: V) => void;
}) {
  const [state, setState] = useState<AutosaveState>({ status: "idle" });
  // The latest save and validate, read when a save runs (not during render).
  const [{ saver, latest }] = useState(() => {
    const latest = { save, validate };
    return {
      latest,
      saver: createAutosaver<V>({
        initial,
        delay,
        equals,
        save: (v) => latest.save(v),
        validate: (v) => latest.validate?.(v) ?? null,
        onState: setState,
      }),
    };
  });
  useLayoutEffect(() => {
    Object.assign(latest, { save, validate });
  });
  const seen = useRef(initial);
  const same = equals ?? Object.is;
  useEffect(() => {
    if (same(seen.current, initial)) return;
    seen.current = initial;
    if (saver.reset(initial)) onExternalChange?.(initial);
    // Only a new stored value matters; the callbacks are read when it arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial]);
  useEffect(() => {
    const s = saver as unknown as Autosaver<never>;
    live.add(s);
    listen();
    return () => {
      live.delete(s);
      // Leaving the page inside the app (a link, the menu): save what's waiting.
      void saver.flush();
    };
  }, [saver]);
  return { state, change: saver.change, commit: saver.commit, flush: saver.flush, retry: saver.retry };
}

/** How long a save runs before the small bar shows beside "Saving…" (every wait over 0.5 s shows a bar). */
export const SAVE_BAR_AFTER = 400;

/** The bar beside "Saving…", once a save has taken a moment (mounted for each save, so the clock starts with it). */
function SavingBar() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setShown(true), SAVE_BAR_AFTER);
    return () => clearTimeout(t);
  }, []);
  return shown ? (
    <span className="inline-flex w-10">
      <ProgressBar label="Saving your change" />
    </span>
  ) : null;
}

/** "Saving…", "Saved", or "Couldn't save · Retry". Invalid values are explained next to the field instead. */
export function SaveStatus({ state, onRetry }: { state: AutosaveState; onRetry: () => void }) {
  return (
    <span aria-live="polite" className="inline-flex min-h-4 items-center gap-1.5 text-xs">
      {state.status === "saving" ? <SavingBar /> : null}
      {state.status === "pending" || state.status === "saving" ? <span className="text-fg-2">Saving…</span> : null}
      {state.status === "saved" ? (
        <span className="inline-flex items-center gap-1 text-sage">
          <IconCheck width={12} height={12} /> Saved
        </span>
      ) : null}
      {state.status === "error" ? (
        <span role="alert" className="text-red">
          {state.message === "Couldn't save" ? "Couldn't save" : state.message} ·{" "}
          <button type="button" onClick={onRetry} className="font-medium underline underline-offset-2 hover:no-underline">
            Retry
          </button>
        </span>
      ) : null}
    </span>
  );
}

/** A label row with the save status on the right, the control, then a hint or the reason a value can't be saved. */
export function AutoFieldFrame({
  label,
  htmlFor,
  hint,
  state,
  onRetry,
  children,
}: {
  label: string;
  htmlFor?: string;
  hint?: ReactNode;
  state: AutosaveState;
  onRetry: () => void;
  children: ReactNode;
}) {
  const invalid = state.status === "invalid" ? state.message : null;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        {htmlFor ? (
          <label htmlFor={htmlFor} className="text-ui font-medium text-fg">
            {label}
          </label>
        ) : (
          <span className="text-ui font-medium text-fg">{label}</span>
        )}
        <SaveStatus state={state} onRetry={onRetry} />
      </div>
      {children}
      {invalid ? (
        <span role="alert" className="text-xs text-red">
          {invalid}
        </span>
      ) : hint ? (
        <span className="text-xs text-fg-2">{hint}</span>
      ) : null}
    </div>
  );
}

/** A text field that saves itself 800 ms after typing stops, and when it loses focus. */
export function AutoText({
  label,
  hint,
  initial,
  save,
  validate,
  multiline = false,
  rows = 3,
  placeholder,
  maxLength,
  disabled,
  autoComplete,
}: {
  label: string;
  hint?: ReactNode;
  initial: string;
  save: (value: string) => Promise<SaveResult>;
  validate?: (value: string) => string | null;
  multiline?: boolean;
  rows?: number;
  placeholder?: string;
  maxLength?: number;
  disabled?: boolean;
  autoComplete?: string;
}) {
  const id = useId();
  const [value, setValue] = useState(initial);
  const auto = useAutosave({ initial, save, validate, onExternalChange: setValue });
  const invalid = auto.state.status === "invalid";
  const common = {
    id,
    value,
    placeholder,
    maxLength,
    disabled,
    autoComplete,
    "aria-invalid": invalid || undefined,
    onChange: (e: { target: { value: string } }) => {
      setValue(e.target.value);
      auto.change(e.target.value);
    },
    onBlur: () => void auto.flush(),
  };
  return (
    <AutoFieldFrame label={label} htmlFor={id} hint={hint} state={auto.state} onRetry={() => void auto.retry()}>
      {multiline ? (
        <textarea {...common} rows={rows} className={`${textareaClass} ${invalid ? "border-red" : ""}`} />
      ) : (
        <input {...common} className={`${inputClass} ${invalid ? "border-red" : ""}`} />
      )}
    </AutoFieldFrame>
  );
}
