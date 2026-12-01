// Server actions in the desktop bundle (docs/stage4-conversion.md, "Actions").
//
// A converted action lives in a `<file>.desktop.ts` twin next to the
// "use server" file, with the same name and arguments, and calls the same
// tables or RPCs through db() (or engineApi() for server-only work), then
// revalidatePath() as before. Until then the build puts this stub in its place.
/* eslint-disable @typescript-eslint/no-unused-vars -- the signatures match what callers pass */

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
