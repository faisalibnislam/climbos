// The same from outside: the addresses, fields and answers another product gets. Nothing here reaches the cloud.
import { beforeEach, expect, test, vi } from "vitest";
const back = vi.hoisted(() => ({ calls: [] as [string, Record<string, unknown>][], rows: [] as object[], ended: false }));
vi.mock("server-only", () => ({}));
vi.mock("./cloud", async (orig) => { const real = await orig<typeof import("./cloud")>(); return { ...real, cloud: async (fn: string, args: Record<string, unknown>) => {
  back.calls.push([fn, args]);
  if (back.ended) throw new real.CloudError("signed_out", "This connection has ended. Connect climbOS again.");
  return fn === "runs.list" ? back.rows : fn === "keys.whoami" ? { team: "t1", name: "Tidemill" } : fn === "keys.scopes" ? ["runs:read"] : null;
} }; });
import * as v1 from "@/app/api/v1/[...path]/route";
import * as oauth from "@/app/oauth/[action]/route";
import * as known from "@/app/.well-known/[...name]/route";

const row = (o: object = {}) => ({ uuid: "u1", host: "shop.example", project: null, subject: null, status: "finished", date: 1000, updatedAt: 9000, finishedAt: 5000, found: { critical: 1, high: 1, medium: 0, low: 2, top: [{ title: "Broken", severity: "critical" }] }, headline: "h", score: 70, charged: 0, limit: 0, visitors: 3, done: 3, ...o });
const read = async (path: string) => { const r = await v1.GET(new Request(`https://climbos.app/api/v1/${path}`, { headers: { authorization: "Bearer cos_at_x" } }), { params: Promise.resolve({ path: path.split("?")[0]!.split("/") }) }); return { status: r.status, body: await r.json() }; };
const revoke = (body: string) => oauth.POST(new Request("https://climbos.app/oauth/revoke", { method: "POST", body }), { params: Promise.resolve({ action: "revoke" }) });
beforeEach(() => { back.calls = []; back.rows = [row()]; back.ended = false; });

test("/me says whose team it is and what may be done", async () => {
  expect(await read("me")).toEqual({ status: 200, body: { team: { id: "t1", name: "Tidemill" }, scopes: ["runs:read"] } });
  back.ended = true;
  expect((await read("me")).status).toBe(401);
});
test("a listed test has its short result, when it finished and a link to its report", async () => {
  const { body } = await read("tests");
  expect(body.data[0]).toMatchObject({ finished_at: "1970-01-01T00:00:05.000Z", url: expect.stringMatching(/\/app\/tests\/u1$/), problems: { critical: 1, high: 1, medium: 0, low: 2, top: [{ title: "Broken", severity: "critical" }] } });
  back.rows = [row({ status: "running", found: null, finishedAt: null })];
  expect((await read("tests")).body.data[0]).toMatchObject({ finished_at: null, problems: null });
});
test("a shelf's problems are counted but not named, since they can name a real rival", async () => {
  back.rows = [row({ subject: "shelf" })];
  expect((await read("tests")).body.data[0].problems).toEqual({ critical: 1, high: 1, medium: 0, low: 2, top: null });
});
test("finished_since asks for what finished since then, and the next page goes on from the last one's finish", async () => {
  const { body } = await read("tests?finished_since=1970-01-01T00:00:02Z&limit=1");
  expect(back.calls.find(([fn]) => fn === "runs.list")![1]).toMatchObject({ finishedSince: 2000, limit: 1 });
  expect(body.next_before).toBe("1970-01-01T00:00:05.000Z");
  expect((await read("tests?limit=1")).body.next_before).toBe("1970-01-01T00:00:01.000Z");
  expect(await read("tests?finished_since=soon")).toMatchObject({ status: 400, body: { error: { message: expect.stringContaining("finished_since") } } });
});
test("access can be given back, and the answer never tells whether a token was real", async () => {
  expect((await revoke("token=cos_rt_x&client_id=app&token_type_hint=refresh_token")).status).toBe(200);
  expect(back.calls).toEqual([["keys.giveBack", { secret: "cos_rt_x", client: "app" }]]);
  expect((await revoke("")).status).toBe(400);
  const about = await (await known.GET(new Request("https://climbos.app"), { params: Promise.resolve({ name: ["oauth-authorization-server"] }) })).json();
  expect(about).toMatchObject({ revocation_endpoint: expect.stringMatching(/\/oauth\/revoke$/), revocation_endpoint_auth_methods_supported: ["none"] });
});
