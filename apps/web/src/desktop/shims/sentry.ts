// @sentry/nextjs in the desktop bundle. Error tracking in the window comes back
// with Sentry's browser SDK in a later step (stage 4 risk list); until then
// errors are logged to the console only.
export function captureException(error: unknown): string {
  console.error("[climbOS]", error);
  return "";
}
export function captureMessage(message: string): string {
  console.warn("[climbOS]", message);
  return "";
}
export function setUser(): void {}
export function setTag(): void {}
export function setContext(): void {}
export function addBreadcrumb(): void {}
export function init(): void {}
export function withScope(fn: (scope: { setTag: () => void; setExtra: () => void; setContext: () => void }) => void): void {
  fn({ setTag() {}, setExtra() {}, setContext() {} });
}
export const captureRouterTransitionStart = () => {};
