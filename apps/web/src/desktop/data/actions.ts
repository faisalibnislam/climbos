// Server actions in the desktop bundle (docs/stage4-conversion.md, "Actions").
//
// A converted action lives in a `<file>.desktop.ts` twin next to the
// "use server" file, with the same name and arguments, and calls the same
// tables or RPCs through db() (or engineApi() for server-only work), then
// revalidatePath() as before. Until then the build puts this stub in its place.
/* eslint-disable @typescript-eslint/no-unused-vars -- the signatures match what callers pass */
import { isRedirect } from "@tanstack/react-router";
import { followRedirect, refreshSettled } from "./cache";

export class NotConvertedError extends Error {
  constructor(file: string, name: string) {
    super(`This action hasn't moved to the desktop app yet (${name} in ${file}).`);
    this.name = "NotConvertedError";
  }
}

export function notConverted(file: string, name: string) {
  return async (..._args: unknown[]): Promise<never> => {
    throw new NotConvertedError(file, name);
  };
}

/**
 * Wraps every action the bundle runs (twins and DESKTOP_AS_IS originals). An action that calls
 * redirect() throws the router's redirect, which used to reach React as an uncaught "Response"
 * (logged, though the error boundary then navigated). Here it becomes a quiet navigation, and the
 * action resolves with the state it was given (useActionState's previous state), so the form
 * doesn't flash an error on the way out.
 */
export function desktopAction<F>(fn: F): F {
  if (typeof fn !== "function") return fn;
  const wrapped = async (...args: unknown[]) => {
    try {
      const out = await (fn as (...a: unknown[]) => unknown)(...args);
      // The action's revalidatePath()/refresh() reloads the page: end the action when the new data is on screen.
      await refreshSettled();
      return out;
    } catch (e) {
      if (!isRedirect(e)) throw e;
      followRedirect((e as unknown as { options: Record<string, unknown> }).options ?? {});
      return args.length >= 2 && args[1] instanceof FormData ? args[0] : undefined;
    }
  };
  return wrapped as F;
}
