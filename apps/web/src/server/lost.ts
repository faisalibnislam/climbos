// An error that was caught and answered with "climbOS had a problem". The log has it, and Sentry hears of it once SENTRY_DSN is set.
import { after } from "next/server";

/** `where` is a fixed word or a function's name, never something a person wrote. Sentry gets the error scrubbed, see instrumentation.ts. */
export function lost(where: string, e: unknown): void {
  console.error(where, e instanceof Error ? e.message : e);
  if (!process.env.SENTRY_DSN?.trim()) return;
  // A function on Vercel may stop once it has answered, so sending is part of the request.
  const tell = async () => {
    try { const Sentry = await import("@sentry/nextjs"); Sentry.captureException(e, { tags: { route: where } }); await Sentry.flush(2000); }
    catch { /* A Sentry that can't be reached never breaks an answer. */ }
  };
  try { after(tell); } catch { void tell(); }
}
