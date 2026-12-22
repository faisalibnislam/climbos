// A cloud with connections switched on, for tests of what is read through one. Every request is answered by the pretend accounts and kept.
import { convexTest } from "convex-test";
import { expect, vi } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import type { Role } from "../convex/access";
import { fakeFetch } from "../convex/fake/index";
import { b64url, DAY, HOUR, sha256 } from "../convex/lib";
import type { Provider } from "../convex/providers";
import schema from "../convex/schema";
import { createTeam } from "../convex/teams";

const modules = import.meta.glob("../convex/**/*.ts");
const KEYS = { SEAL_KEY: b64url(new Uint8Array(32).fill(7)), CONNECT_GOOGLE_ID: "g", CONNECT_GOOGLE_SECRET: "gs", CONNECT_META_ID: "m", CONNECT_META_SECRET: "ms" };
export type Sent = { method: string; url: string; headers: Headers; body: string };
export const sent: Sent[] = [];
export const logged: string[] = [];
/** The answers to give before the pretend accounts are asked, one for each request. */
export const instead: (Response | null)[] = [];
export const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

export function begin() {
  sent.length = logged.length = instead.length = 0;
  Object.assign(process.env, KEYS);
  delete process.env.CONNECT_FAKE;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? "GET", url, headers: new Headers(init.headers), body: String(init.body ?? "") });
    return instead.shift() ?? fakeFetch(url, init);
  });
  for (const m of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, m).mockImplementation((...a) => { logged.push(a.map(String).join(" ")); });
}
export function end() {
  expect(logged.join()).not.toMatch(/fake-(access|refresh|meta)/);
  vi.unstubAllGlobals(); vi.restoreAllMocks();
  for (const k of Object.keys(KEYS)) delete process.env[k];
}

export const start = () => convexTest(schema, modules);
export type T = ReturnType<typeof start>;
let n = 0;
/** Someone signed in, in the team given or in one of their own. */
export async function someone(t: T, role: Role = "owner", team?: Id<"teams">) {
  const token = `connected-${++n}`, hash = await sha256(token), now = Date.now();
  return await t.run(async (c) => {
    const user = await c.db.insert("users", { email: `c${n}@example.test`, name: "Ann", staff: false, recovery: [], createdAt: now });
    await c.db.insert("sessions", { hash, user, stage: "full", client: "web", device: "Test", createdAt: now, seenAt: now, expiresAt: now + HOUR });
    if (!team) return { token, user, team: await createTeam(c, user, "Ann’s team") };
    await c.db.insert("members", { team, user, role, joinedAt: now });
    return { token, user, team };
  });
}
export const switchOn = (t: T, which: Provider, by: Id<"users">) => t.run((c) => c.db.insert("settings", { connect: { [which]: true }, by, updatedAt: Date.now() }));
export const used = (t: T, key: string, count: number) => t.run((c) => c.db.insert("limits", { key, count, resetsAt: Date.now() + DAY }));
/** What a refusal says. convex-test writes it as text once for each function it passes through. */
export const problem = async (p: Promise<unknown>) => p.then(() => ({ code: "ok", message: "" }), (e) => {
  let data = e.data ?? { code: String(e), message: "" };
  while (typeof data === "string") data = JSON.parse(data);
  return data as { code: string; message: string };
});
/** A request's parameters. */
export const asked = (s: Sent) => new URL(s.url).searchParams;
