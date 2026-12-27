// A start that meets the credits of a running test at the team's row is tried again before anybody hears of it. Nothing leaves this file: the backend is a pretend fetch.
import { beforeEach, expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));
const at = vi.hoisted(() => ({ lost: vi.fn(), answers: [] as (() => Response)[], asked: [] as { fn: string; args: { uuid?: string } }[] }));
vi.mock("./lost", () => ({ lost: at.lost }));
vi.stubEnv("CLOUD_URL", "http://cloud.test"); vi.stubEnv("WEB_SECRET", "web");
vi.stubGlobal("fetch", async (_: string, o: { body: string }) => { at.asked.push(JSON.parse(o.body)); return at.answers.shift()!(); });
const { cloud } = await import("./cloud");

const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status }), said = (code: string) => json({ error: { code, message: "climbOS had a problem. Try again in a minute." } }, code === "server" ? 500 : 400), gateway = () => new Response("<html>502", { status: 502 }), yes = json({ value: { uuid: "r1" } });
const start = (fn = "runs.create") => cloud(fn as "runs.create", { uuid: "r1" } as never).then((x) => (x as { uuid: string }).uuid, (e: { code: string }) => e.code);
const given = (...answers: (() => Response)[]) => { at.answers = answers; at.asked = []; };
beforeEach(() => { at.lost.mockClear(); vi.spyOn(globalThis, "setTimeout").mockImplementation(((f: () => void) => { queueMicrotask(f); return 0; }) as never); });

test("a start is tried three times with the same id, and only the last refusal is told", async () => {
  given(said("server"), gateway, yes); expect(await start()).toBe("r1"); expect(at.asked.map((a) => a.args.uuid)).toEqual(["r1", "r1", "r1"]); expect(at.lost).not.toHaveBeenCalled();
  given(said("server"), said("server"), said("server"), yes); expect(await start()).toBe("server"); expect(at.asked).toHaveLength(3); expect(at.lost).toHaveBeenCalledTimes(1);
  given(said("server"), yes); expect(await start("studies.create")).toBe("r1");
});
test("a plain no is no fault, and is told at once", async () => {
  given(said("no_credit"), yes); expect(await start()).toBe("no_credit"); expect(at.asked).toHaveLength(1);
});
test("a file is kept once, and so are the tests of several groups: they are tried again only when the backend itself says that nothing was kept", async () => {
  given(said("server"), yes); expect(await start("assets.uploadUrl")).toBe("r1");
  given(said("server"), yes); expect(await start("assets.add")).toBe("r1");
  for (const fn of ["assets.add", "studies.create"]) { given(gateway, yes); expect([fn, await start(fn), at.asked.length]).toEqual([fn, "server", 1]); }
});
test("anything else is asked once, since doing it twice may count twice", async () => {
  given(said("server"), yes); expect(await start("schedules.create")).toBe("server"); expect(at.asked).toHaveLength(1);
});
