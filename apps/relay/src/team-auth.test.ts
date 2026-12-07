// The team token and its change when someone is removed (team-auth.ts), on
// node:sqlite in place of a Durable Object's storage: the first push sets the
// team up; `rotate` swaps in the new token; the old one then gets only the
// signed record (410), for every action; a wrong token stays 403; a second
// change chains; bad input changes nothing.
import { createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { SqlLike } from "./site";
import { AUTH_LIMITS, TeamAuthCore } from "./team-auth";

function sqlite(): SqlLike {
  const db = new DatabaseSync(":memory:");
  return {
    exec(query: string, ...bindings: unknown[]) {
      const st = db.prepare(query);
      const rows = /^\s*select/i.test(query) ? (st.all(...(bindings as never[])) as Record<string, unknown>[]) : (st.run(...(bindings as never[])), []);
      return { toArray: () => rows as never[] };
    },
  };
}

const hash = (t: string) => createHash("sha256").update(t).digest("hex");
const token = () => randomBytes(32).toString("base64url");

async function body(r: Response) {
  return { status: r.status, ...((await r.json()) as Record<string, unknown>) };
}

describe("team token", () => {
  it("is set by the first push and refuses anyone else", async () => {
    const a = new TeamAuthCore(sqlite());
    const t = hash(token());
    const before = a.check(t, false);
    expect(before.ok).toBe(false);
    if (!before.ok) expect(before.response.status).toBe(404);
    expect(a.known()).toBe(false);
    expect(a.check(t, true).ok).toBe(true);
    expect(a.known()).toBe(true);
    expect(a.check(t, false).ok).toBe(true);
    const wrong = a.check(hash(token()), true);
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.response.status).toBe(403);
  });

  it("after a change of key the old token only gets the signed record, and the new one works", async () => {
    let now = 1_000;
    const a = new TeamAuthCore(sqlite(), () => now);
    const [t0, t1, t2] = [hash(token()), hash(token()), hash(token())];
    a.check(t0, true);
    const r1 = await body(a.rotate(t0, { tokenHash: t1, record: '{"epoch":1}', epoch: 1 }));
    expect(r1).toEqual({ status: 200, ok: true });
    expect(a.check(t1, false).ok).toBe(true);
    const old = a.check(t0, true);
    expect(old.ok).toBe(false);
    if (!old.ok) expect(await body(old.response)).toEqual({ status: 410, error: "The team's key changed", rotated: '{"epoch":1}' });

    // A second removal chains: the first old token still gets the first record, the second its own.
    now += 1_000;
    expect((await body(a.rotate(t1, { tokenHash: t2, record: '{"epoch":2}', epoch: 2 }))).status).toBe(200);
    const o0 = a.check(t0, false);
    const o1 = a.check(t1, false);
    if (o0.ok || o1.ok) throw new Error("old tokens must be refused");
    expect((await body(o0.response)).rotated).toBe('{"epoch":1}');
    expect((await body(o1.response)).rotated).toBe('{"epoch":2}');
    expect(a.check(t2, false).ok).toBe(true);

    // Long after, a retired token is just wrong.
    now += AUTH_LIMITS.keepRetiredMs + 1;
    const late = a.check(t0, false);
    if (late.ok) throw new Error("refused");
    expect(late.response.status).toBe(403);
  });

  it("refuses a change with bad input or from a token that isn't the current one", async () => {
    const a = new TeamAuthCore(sqlite());
    const [t0, t1] = [hash(token()), hash(token())];
    a.check(t0, true);
    expect((await body(a.rotate(t0, { tokenHash: "nothex", record: "r", epoch: 1 }))).status).toBe(400);
    expect((await body(a.rotate(t0, { tokenHash: t0, record: "r", epoch: 1 }))).status).toBe(400);
    expect((await body(a.rotate(t0, { tokenHash: t1, record: "", epoch: 1 }))).status).toBe(400);
    expect((await body(a.rotate(t0, { tokenHash: t1, record: "x".repeat(AUTH_LIMITS.recordChars + 1), epoch: 1 }))).status).toBe(400);
    expect((await body(a.rotate(t0, { tokenHash: t1, record: "r", epoch: 0 }))).status).toBe(400);
    expect((await body(a.rotate(t1, { tokenHash: hash(token()), record: "r", epoch: 1 }))).status).toBe(403);
    // Nothing changed.
    expect(a.check(t0, false).ok).toBe(true);
  });
});
