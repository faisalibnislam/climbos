// Google's key on its way from Admin to the cloud: asked about once at Google, in a header, and never said again.
import { beforeEach, describe, expect, test, vi } from "vitest";

const at = vi.hoisted(() => ({ cloud: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("./cloud", async () => ({ cloud: at.cloud, site: () => "https://climbos.test", CloudError: (await import("@climbos/cloud/client")).CloudError }));
vi.mock("./session", async (original) => ({ ...(await original<object>()), token: async () => "s1" }));
const { custom, direct } = await import("./actions"), { CloudError } = await import("./cloud");

const KEY = "AIzaSyA-stand-in-that-nobody-has-1234567", save = (key: string) => custom["models.saveListenKey"]({ token: "s1", request: new Request("https://climbos.test") } as never, { key });
let asked: { url: string; init: RequestInit }[] = [], status = 200;
const said = async (p: Promise<unknown>) => await p.then(() => "ok", (e: Error & { code?: string }) => `${e.code}: ${e.message}`);
beforeEach(() => { [asked, status] = [[], 200]; at.cloud.mockReset().mockResolvedValue({}); vi.stubGlobal("fetch", async (url: string, init: RequestInit) => { asked.push({ url, init }); return Response.json({ error: { message: KEY } }, { status }); }); });

describe("saving the key", () => {
  test("asks whether this person may, then Google, then keeps it", async () => {
    await save(` ${KEY} `);
    expect(at.cloud.mock.calls).toEqual([["models.listenAccount", { token: "s1" }], ["models.setListenKey", { token: "s1", key: KEY }]]);
    expect(asked).toHaveLength(1); expect(asked[0]!.url).toBe("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1"); expect(asked[0]!.init.headers).toEqual({ "x-goog-api-key": KEY });
  });
  test("one Google doesn't take isn't kept, and isn't repeated", async () => {
    for (const no of [400, 401, 403]) { status = no; const why = await said(save(KEY)); expect(why).toMatch(/^invalid: Google doesn’t accept/); expect(why).not.toContain(KEY); }
    expect(at.cloud.mock.calls.map(([f]) => f)).not.toContain("models.setListenKey");
  });
  test("Google away keeps nothing either", async () => { status = 503; expect(await said(save(KEY))).toMatch(/^offline/); expect(at.cloud.mock.calls.map(([f]) => f)).not.toContain("models.setListenKey"); });
  test("whoever may not is told before Google hears of the key", async () => { at.cloud.mockRejectedValue(new CloudError("forbidden", "No.")); expect(await said(save(KEY))).toMatch(/^forbidden/); expect(asked).toEqual([]); });
  test("a key of Claude's never goes to Google", async () => { expect(await said(save("sk-ant-api03-something-long-enough"))).toMatch(/^invalid/); expect(asked).toEqual([]); });
  test("a browser can't ask for what only the web server needs", () => { expect(direct).not.toContain("models.listening"); expect(direct).not.toContain("models.setListenKey"); });
});
