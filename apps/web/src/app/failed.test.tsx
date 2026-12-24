// @vitest-environment happy-dom
// A page of the app that breaks shows a kind page. Sentry must hear of it all the same.
import { afterEach, expect, test, vi } from "vitest";
import { clear, draw, said } from "@/screens/dom.fixture";

const sentry = vi.hoisted(() => ({ init: vi.fn(), captureException: vi.fn() }));
vi.mock("@sentry/nextjs", () => sentry);
const { default: Failed } = await import("./(app)/error");
afterEach(async () => { await clear(); vi.unstubAllEnvs(); sentry.captureException.mockClear(); });

test("a page that broke is told to Sentry once", async () => {
  vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "https://k@o1.ingest.us.sentry.io/2");
  const e = new Error("broke");
  await draw(<Failed error={e} reset={() => {}} />); await draw(<Failed error={e} reset={() => {}} />);
  await vi.waitFor(() => expect(sentry.captureException.mock.calls).toEqual([[e]]));
  expect(said()).toContain("Try again");
});
test("nothing is loaded or sent while Sentry is off", async () => {
  vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "");
  await draw(<Failed error={new Error("broke")} reset={() => {}} />); await new Promise((go) => setTimeout(go, 10));
  expect(sentry.captureException).not.toHaveBeenCalled();
});
