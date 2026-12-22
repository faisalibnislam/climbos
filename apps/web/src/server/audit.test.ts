// Bugs found in the audit of 2026-12-23, with a stand-in backend. Nothing here reaches Claude or a real server.
import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));
const jar = vi.hoisted(() => ({ gone: false }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "t" }), set: (_: string, v: string, o?: { maxAge?: number }) => { if (!v || o?.maxAge === 0) jar.gone = true; }, delete: () => { jar.gone = true; } }), headers: async () => new Headers() }));
const back = vi.hoisted(() => ({ down: false, calls: [] as string[], body: "" }));
vi.mock("./cloud", async (real) => {
  const { CloudError, ...rest } = await real<typeof import("./cloud")>();
  return { ...rest, CloudError, cloud: async (fn: string, a: Record<string, unknown>) => {
    back.calls.push(fn);
    if (back.down) throw new CloudError("offline", "climbOS couldn’t be reached.");
    if (fn === "chats.get") return { id: "c", title: "Hi", body: back.body };
    if (fn === "chats.take") { if (JSON.parse(back.body).pending?.id !== a.pending) throw new CloudError("taken", "That was answered already."); back.body = String(a.body); return null; }
    if (fn === "chats.save") { back.body = String(a.body); return "c"; }
    return fn === "keys.register" ? { client: "x" } : null;
  } };
});
import * as shared from "@/app/r/[share]/[[...image]]/route";
import * as stop from "@/app/stop/[client]/route";
import * as v1 from "@/app/api/v1/[...path]/route";
import * as oauth from "@/app/oauth/[action]/route";
import { proxy } from "@/proxy";
import { NextRequest } from "next/server";
import { decide } from "./assistant";
import { custom } from "./actions";

const LONG = "a".repeat(32);
beforeEach(() => { back.down = false; back.calls = []; jar.gone = false; vi.spyOn(console, "error").mockImplementation(() => {}); });

describe("the assistant", () => {
  test("approving twice at once does it once", async () => {
    back.body = JSON.stringify({ messages: [{ role: "user", content: [{ type: "text", text: "Invite Bo" }] }], pending: { kind: "approve", id: "p1", name: "invite_teammate", input: { email: "bo@example.com" }, summary: "" }, results: [] });
    const brain = { send: async () => ({ content: [{ type: "text", text: "Done." }] }) } as never, who = { token: "t", team: "team" as never, signal: new AbortController().signal, brain };
    const both = await Promise.allSettled([decide(who, "c", true, "/app"), decide(who, "c", true, "/app")]);
    expect(both.map((x) => x.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(back.calls.filter((x) => x === "teams.invite")).toHaveLength(1);
  });
  test("a lost answer leaves no button to press again", async () => {
    back.body = JSON.stringify({ messages: [], pending: { kind: "approve", id: "p1", name: "invite_teammate", input: { email: "bo@example.com" }, summary: "" }, results: [] });
    let kept = "";
    const brain = { send: async () => { kept = back.body; throw new Error("lost"); } } as never;
    await expect(decide({ token: "t", team: "team" as never, signal: new AbortController().signal, brain }, "c", true, "/app")).rejects.toThrow();
    expect(JSON.parse(kept)).toMatchObject({ pending: null, messages: [{ role: "user", content: [{ tool_use_id: "p1" }] }] });
  });
});

describe("when the backend is down", () => {
  test("a shared report says so without naming climbOS", async () => {
    back.down = true;
    const r = await shared.GET(new Request(`https://reports.example.com/r/${LONG}`), { params: Promise.resolve({ share: LONG }) }), text = await r.text();
    expect(r.status).toBe(503);
    expect(text).toContain("can’t be loaded right now");
    expect(text).not.toMatch(/climbos/i);
  });
  test("the link that stops emails says nothing changed", async () => {
    back.down = true;
    for (const f of [stop.GET, stop.POST]) {
      const r = await f(new Request("https://x.example/stop/a"), { params: Promise.resolve({ client: LONG }) });
      expect(r.status).toBe(503);
      expect(await r.text()).toContain("Nothing has changed");
    }
  });
  test("signing out still forgets this browser", async () => {
    back.down = true;
    await custom["auth.signOut"]({ token: "t", request: new Request("https://x.example") } as never, {}).catch(() => {});
    expect(jar.gone).toBe(true);
  });
});

test("a team's own address never leaves the report pages", () => {
  const to = (path: string) => proxy(new NextRequest(`https://reports.agency.com${path}`, { headers: { host: "reports.agency.com" } })).headers.get("x-middleware-rewrite");
  expect(new URL(to("/p/abc")!).pathname).toBe("/r/p/abc");
  expect(new URL(to("/")!).pathname).toBe("/r/none");
});

test("a body that isn't an object is the caller's mistake, not climbOS's", async () => {
  const send = (path: string[]) => v1.POST(new Request("https://x.example/api/v1", { method: "POST", body: "null", headers: { authorization: "Bearer cos_live_x" } }), { params: Promise.resolve({ path }) });
  for (const path of [["tests"], ["problems"], ["tests", "x", "questions"], ["tests", "x", "retest"], ["tests", "x", "pause"]]) expect((await send(path)).status, path.join("/")).toBe(400);
  expect((await oauth.POST(new Request("https://x.example", { method: "POST", body: "null" }), { params: Promise.resolve({ action: "register" }) })).status).toBeLessThan(500);
});

test("the app is told which address was asked for, and a visitor can't make it up", () => {
  const r = proxy(new NextRequest("http://localhost:3000/app/tests/abc?tab=findings", { headers: { host: "localhost:3000", "x-path": "https://evil.example" } }));
  expect(r.headers.get("x-middleware-request-x-path")).toBe("/app/tests/abc?tab=findings");
});
