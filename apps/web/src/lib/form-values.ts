/**
 * What a person typed into a form, echoed back by a server action that
 * failed, so the form can fill itself in again (see components/action-form).
 *
 * Files and React's internal `$ACTION_…` fields are left out, and long values
 * are cut, so an echo never carries more than the form sent.
 */
export type FormValues = Record<string, string | string[]>;

const MAX_VALUE = 20_000;

export function formValues(fd: FormData): FormValues {
  const out: FormValues = {};
  for (const [key, raw] of fd.entries()) {
    if (key.startsWith("$ACTION") || typeof raw !== "string") continue;
    const value = raw.slice(0, MAX_VALUE);
    const prev = out[key];
    out[key] = prev === undefined ? value : Array.isArray(prev) ? [...prev, value] : [prev, value];
  }
  return out;
}

/** Adds the submitted values to a failed result, so the form re-fills. */
export function withValues<S extends object | undefined>(fd: FormData, state: S): S {
  if (!state || !(state as { error?: unknown }).error) return state;
  return { ...state, values: formValues(fd) };
}

/** One value from an echo: the first one when a name was sent more than once. */
export function valueOf(values: FormValues | undefined, name: string): string | undefined {
  const v = values?.[name];
  return Array.isArray(v) ? v[0] : v;
}
