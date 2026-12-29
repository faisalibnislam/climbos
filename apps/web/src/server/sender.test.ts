// The web server's part in a team's own sending address: only for someone signed in, and the backend decides the rest.
import { beforeEach, expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));
const calls: [string, unknown][] = [], view = { address: "reports@agency.test", domain: "agency.test", state: "waiting", records: [], checkedAt: 1, problem: null };
vi.mock("./cloud", async (original) => ({ ...(await original<object>()), cloud: async (name: string, args: unknown) => { calls.push([name, args]); return name === "senders.remove" ? null : view; } }));
const { custom, direct } = await import("./actions"), { isFreeMail } = await import("@climbos/cloud/free-mail"), { teamFor } = await import("@/screens/admin-invites");
beforeEach(() => { calls.length = 0; });
const request = new Request("https://climbos.test"), ask = { token: "t", request } as never, team = "team1" as never;

test("adding, checking and removing go to the backend with who asks", async () => {
  expect(await custom["sender.add"](ask, { team, address: "reports@agency.test" })).toEqual(view); expect(await custom["sender.check"](ask, { team })).toEqual(view); expect(await custom["sender.remove"](ask, { team })).toBeUndefined();
  expect(calls).toEqual([["senders.add", { token: "t", team, address: "reports@agency.test" }], ["senders.check", { token: "t", team }], ["senders.remove", { token: "t", team }]]); expect(direct).toContain("senders.get");
});
test("nobody who is signed out gets that far", async () => {
  const out = { token: null, request } as never;
  for (const go of [() => custom["sender.add"](out, { team, address: "a@agency.test" }), () => custom["sender.check"](out, { team }), () => custom["sender.remove"](out, { team })]) await expect(go()).rejects.toThrow("Sign in to continue."); expect(calls).toEqual([]);
});
test("a free mail address names no company, and one that only begins like it does", () => {
  expect(["gmail.com", "yahoo.co.uk", "hotmail.com.br", "me.com", "agency.com", "live.agency.com", "gmail.com.agency.com"].map(isFreeMail)).toEqual([true, true, true, true, false, false, false]);
  expect([teamFor("ann.lee@gmail.com"), teamFor("ann@bakers.com")]).toEqual(["Ann", "Bakers"]);
});
