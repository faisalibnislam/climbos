// Why sign-in sent someone back. The address carries only a short code, never
// the message itself, so nobody can put their own words on the sign-in page.

export type SignInError = { kind: "invite-only" | "failed"; message: string };

const MESSAGES: Record<string, SignInError> = {
  "invite-only": {
    kind: "invite-only",
    message: "This Google account isn't invited yet. climbOS is invite-only for now: request a demo and we'll set you up.",
  },
  failed: { kind: "failed", message: "We couldn't finish signing you in. Please try again." },
  start: { kind: "failed", message: "Google sign-in didn't start. Please try again in a moment." },
};

export type SignInErrorCode = "invite-only" | "failed" | "start";

/** The message for an `?error=` code; anything unknown reads as a failed sign-in. */
export function signInError(code: string | undefined | null): SignInError | null {
  if (!code) return null;
  return MESSAGES[code] ?? MESSAGES.failed;
}
