"use client";

import { createContext, startTransition, use, useActionState, useOptimistic, type FormEvent, type ReactNode } from "react";
import type { FormState } from "@/app/actions";

/*
  A status that changes the moment someone clicks (useOptimistic), for plan
  items ("Add to my list", "Mark done", "Not now") and recommendations
  ("Done", "Not for us"). The new status shows at once; the server action
  runs in the same transition and refreshes the page. If it returns
  { error }, the status falls back to what it was and the error shows.

  Without JavaScript the form still posts to the same server action
  (useActionState keeps the progressive-enhancement endpoint).
*/

type StatusAction = (state: FormState, fd: FormData) => Promise<FormState>;

type Ctx = {
  status: string;
  error: string | undefined;
  formAction: (fd: FormData) => void;
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
  fields: Record<string, string>;
};

const StatusContext = createContext<Ctx | null>(null);

/** The optimistic status inside a StatusScope. */
export function useStatus(): Ctx {
  const ctx = use(StatusContext);
  if (!ctx) throw new Error("useStatus() needs a <StatusScope> around it.");
  return ctx;
}

/**
 * Holds one object's status. Renders `as` (a div, or an li in a list) with
 * `data-status`, so styles can follow the optimistic status
 * (`data-[status=dismissed]:opacity-50`).
 */
export function StatusScope({
  action,
  status,
  fields,
  as: Tag = "div",
  className = "",
  children,
}: {
  action: StatusAction;
  status: string;
  /** Hidden fields sent with every change (the id, the workspace slug). */
  fields: Record<string, string>;
  as?: "div" | "li" | "section";
  className?: string;
  children: ReactNode;
}) {
  const [state, formAction] = useActionState<FormState, FormData>(action, undefined);
  const [optimistic, setOptimistic] = useOptimistic(status);

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const submitter = (e.nativeEvent as SubmitEvent | undefined)?.submitter as HTMLButtonElement | null | undefined;
    const fd = new FormData(e.currentTarget);
    if (submitter?.name) fd.set(submitter.name, submitter.value);
    const next = String(fd.get("status") ?? "");
    // Inside the submit event, so useFormStatus() reports pending too.
    startTransition(() => {
      if (next) setOptimistic(next);
      formAction(fd);
    });
  };

  return (
    <StatusContext value={{ status: optimistic, error: state?.error, formAction, onSubmit, fields }}>
      <Tag data-status={optimistic} className={className}>
        {children}
      </Tag>
    </StatusContext>
  );
}

/** The form for the status buttons: each button is `name="status" value="…"`. */
export function StatusForm({ children, className = "" }: { children: ReactNode; className?: string }) {
  const { formAction, onSubmit, fields } = useStatus();
  return (
    <form action={formAction} onSubmit={onSubmit} className={className}>
      {Object.entries(fields).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      {children}
    </form>
  );
}

/** The last change's error, in plain words, under the buttons. */
export function StatusError({ className = "" }: { className?: string }) {
  const { error } = useStatus();
  return error ? (
    <p role="alert" className={`text-meta text-red ${className}`}>
      {error}
    </p>
  ) : null;
}
