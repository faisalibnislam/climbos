"use client";

import {
  createContext,
  startTransition,
  useActionState,
  useCallback,
  useContext,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type FormEvent,
  type ReactNode,
} from "react";
import { formValues, valueOf, type FormValues } from "@/lib/form-values";
import { useConfirmSubmit, type ConfirmOptions } from "./ui/confirm";

/**
 * Forms wired to a server action, without React 19's reset-on-error.
 *
 * A plain `<form action={formAction}>` is reset by React after every action,
 * even one that returns `{ error }`, so whatever the person typed is lost.
 * Here the submit goes through `onSubmit` instead: the form data is sent to
 * the same action inside a transition, so nothing is reset, and the form is
 * only cleared after a result without an error (`resetOnSuccess`).
 *
 * Without JavaScript the native `action` still posts to the server action.
 * An action can then echo what was typed with `withValues(fd, state)` from
 * lib/form-values, and the fields read it back with `valueOf(values, name)`
 * as their `defaultValue`. With JavaScript, `values` is filled from the
 * submitted data whenever the result has an error, so it is always there.
 *
 * `useFormStatus()` (and so `SubmitButton`) still reports pending.
 */

export type FormAction<S> = (state: S, fd: FormData) => Promise<S>;

type Options<S> = {
  /** The first state (default undefined). */
  initial?: S;
  /** Clear the form after a result with no error. Default true, as React does. */
  resetOnSuccess?: boolean;
  /** Ask before submitting (a climbOS dialog). */
  confirm?: ConfirmOptions | null;
  /** Runs first; call `preventDefault()` to stop the submit. */
  onSubmit?: (e: FormEvent<HTMLFormElement>) => void;
  /** Called once per finished submit, with the new state. */
  onResult?: (state: S) => void;
};

export type ActionFormApi<S> = {
  state: S;
  pending: boolean;
  /** The error message, when the last result had one. */
  error: string | undefined;
  /** What was typed when the last result was an error (from the server's echo, or this browser). */
  values: FormValues | undefined;
  /** Spread on the <form>: `<form {...form} className=…>`. */
  form: {
    action: (fd: FormData) => void;
    onSubmit: (e: FormEvent<HTMLFormElement>) => void;
    ref: (el: HTMLFormElement | null) => void;
  };
  /** The form element, once mounted. */
  formRef: { current: HTMLFormElement | null };
};

function field<T>(state: unknown, key: string): T | undefined {
  return state && typeof state === "object" && key in state ? ((state as Record<string, unknown>)[key] as T) : undefined;
}

function submitterOf(e: FormEvent<HTMLFormElement>): HTMLElement | null {
  const s = (e.nativeEvent as SubmitEvent | undefined)?.submitter ?? null;
  return s instanceof HTMLButtonElement || (s instanceof HTMLInputElement && (s.type === "submit" || s.type === "image")) ? s : null;
}

function dataOf(form: HTMLFormElement, submitter: HTMLElement | null): FormData {
  if (!submitter) return new FormData(form);
  try {
    return new FormData(form, submitter);
  } catch {
    // Older engines without the submitter argument: add its name/value by hand.
    const fd = new FormData(form);
    const s = submitter as HTMLButtonElement;
    if (s.name) fd.append(s.name, s.value);
    return fd;
  }
}

export function useActionForm<S>(action: FormAction<S>, options: Options<S> = {}): ActionFormApi<S> {
  const { initial, resetOnSuccess = true, confirm = null, onSubmit: before, onResult } = options;
  const [state, dispatch, pending] = useActionState<S, FormData>(action as (state: Awaited<S>, fd: FormData) => Promise<S>, initial as Awaited<S>);
  const formRef = useRef<HTMLFormElement | null>(null);
  const [captured, setCaptured] = useState<FormValues | undefined>(undefined);
  const inFlight = useRef(false);
  const ask = useConfirmSubmit(confirm);

  const onSubmit = useCallback(
    (e: FormEvent<HTMLFormElement>) => {
      before?.(e);
      if (e.defaultPrevented) return;
      ask(e);
      if (e.defaultPrevented) return;
      e.preventDefault();
      if (inFlight.current) return;
      const fd = dataOf(e.currentTarget, submitterOf(e));
      setCaptured(formValues(fd));
      inFlight.current = true;
      // Starting the transition inside the submit event keeps useFormStatus() pending.
      startTransition(() => dispatch(fd));
    },
    [before, ask, dispatch],
  );

  // A submit finished: clear the form after a success, keep everything after an error.
  const finished = useEffectEvent((s: S) => {
    if (!field(s, "error") && resetOnSuccess) formRef.current?.reset();
    onResult?.(s);
  });
  useLayoutEffect(() => {
    if (pending || !inFlight.current) return;
    inFlight.current = false;
    finished(state);
  }, [pending, state]);

  const error = field<string>(state, "error") || undefined;
  const echoed = field<FormValues>(state, "values");
  const values = echoed ?? (error ? captured : undefined);
  const ref = useCallback((el: HTMLFormElement | null) => {
    formRef.current = el;
  }, []);

  return { state, pending, error, values, form: { action: dispatch, onSubmit, ref }, formRef };
}

type Ctx = { state: unknown; pending: boolean; error: string | undefined; values: FormValues | undefined };
const ActionFormContext = createContext<Ctx | null>(null);

/** The state of the ActionForm around this component (null outside one). */
export function useActionFormContext() {
  return useContext(ActionFormContext);
}

/** The echoed value for a field, to pass as its `defaultValue`: `defaultValue={useEchoValue("email") ?? ""}`. */
export function useEchoValue(name: string): string | undefined {
  return valueOf(useContext(ActionFormContext)?.values, name);
}

/**
 * A form wired to a server action that keeps what was typed when the action
 * returns an error. Children can be nodes or a function of the form's state.
 *
 *   <ActionForm action={addPartner} className="flex gap-2">
 *     <input name="name" />
 *     <SubmitButton>Add partner</SubmitButton>
 *     <FormMessage />
 *   </ActionForm>
 */
export function ActionForm<S>({
  action,
  initial,
  resetOnSuccess,
  confirm,
  onSubmit,
  onResult,
  children,
  ...rest
}: Omit<ComponentProps<"form">, "action" | "onSubmit" | "children" | "ref"> &
  Options<S> & {
    action: FormAction<S>;
    children: ReactNode | ((api: ActionFormApi<S>) => ReactNode);
  }) {
  const api = useActionForm(action, { initial, resetOnSuccess, confirm, onSubmit, onResult });
  const ctx = useMemo<Ctx>(() => ({ state: api.state, pending: api.pending, error: api.error, values: api.values }), [api.state, api.pending, api.error, api.values]);
  return (
    <ActionFormContext.Provider value={ctx}>
      <form {...rest} {...api.form}>
        {typeof children === "function" ? children(api) : children}
      </form>
    </ActionFormContext.Provider>
  );
}

/**
 * The one-line result under a form: the error in red, the success note in
 * sage, or a quiet `idle` hint. Reads the surrounding ActionForm, or `state`.
 */
export function FormMessage({ state, idle, className = "" }: { state?: { error?: string; ok?: string } | null; idle?: ReactNode; className?: string }) {
  const ctx = useContext(ActionFormContext);
  const s = state === undefined ? (ctx?.state as { error?: string; ok?: string } | undefined) : state;
  const error = field<string>(s, "error");
  const ok = field<string>(s, "ok");
  if (error)
    return (
      <p role="alert" className={`text-meta text-red ${className}`}>
        {error}
      </p>
    );
  if (ok)
    return (
      <p role="status" className={`text-meta text-sage ${className}`}>
        {ok}
      </p>
    );
  return idle ? <p className={`text-meta text-fg-2 ${className}`}>{idle}</p> : null;
}

ActionForm.Message = FormMessage;
