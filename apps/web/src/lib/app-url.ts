/**
 * climbOS's public origin from APP_URL (falls back to https://climbos.app, as
 * Platform status says). Links we hand out are built from this, never from the
 * request's Host header, which the sender of the request controls.
 */
export function appOrigin(): string {
  const raw = process.env.APP_URL?.trim();
  if (raw) {
    try {
      return new URL(raw).origin;
    } catch {
      // fall through
    }
  }
  return "https://climbos.app";
}
