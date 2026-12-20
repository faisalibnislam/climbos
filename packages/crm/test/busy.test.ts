// What climbOS does when Twenty has had enough requests for now.
import { afterEach, expect, test, vi } from "vitest";
import { connect } from "../src/index";

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const FULL = { errors: [{ message: "Rate limit exceeded for apiKey: 100 requests per 60s.", extensions: { code: "RATE_LIMITED" } }], data: null };
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

test("waits and asks again when the limit comes with status 200", async () => {
  vi.useFakeTimers();
  const ask = vi.fn().mockResolvedValueOnce(answer(200, FULL)).mockResolvedValueOnce(answer(429, {})).mockResolvedValueOnce(answer(200, { data: { currentWorkspace: { id: "w", displayName: "Pots" } } }));
  vi.stubGlobal("fetch", ask);
  const done = connect("https://crm.example.com", "key").check();
  await vi.runAllTimersAsync();
  expect(await done).toEqual({ id: "w", name: "Pots" }); expect(ask).toHaveBeenCalledTimes(3);
});
test("says the CRM is busy when it stays that way", async () => {
  vi.useFakeTimers(); vi.stubGlobal("fetch", vi.fn(async () => answer(200, FULL)));
  const done = connect("https://crm.example.com", "key").check().catch((e: unknown) => e);
  await vi.runAllTimersAsync();
  expect(await done).toMatchObject({ code: "offline", message: "The CRM is busy. Try again in a minute." });
});
