// Pictures of an imported ad: at most four, only from Meta's own addresses, and only real pictures of up to 2 MB. No test reaches the internet.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { png } from "../../../../packages/scenes/src/pictures.fixture";

vi.mock("server-only", () => ({}));
vi.mock("node:dns/promises", () => ({ lookup: async () => [{ address: "93.184.216.34", family: 4 }] }));
vi.mock("./cloud", () => ({ CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } }, cloud: vi.fn(), env: () => "", site: () => "https://climbos.test" }));
const { custom } = await import("./actions"), { cloud } = await import("./cloud");

const at = (n: number | string) => `https://scontent.fbcdn.net/${n}.png`, web = vi.fn<(url: string) => Promise<Response>>(), added: Record<string, unknown>[] = [];
const ask = { token: "t", request: new Request("https://climbos.test/api/rpc") }, get = (urls: unknown, token: string | null = "t") => custom["import.pictures"]({ ...ask, token } as never, { team: "team1" as never, urls: urls as string[] });
const image = (b: Uint8Array = png(300, 300), type = "image/png") => new Response(b as BodyInit, { headers: { "content-type": type } });
let role: string;
beforeEach(() => {
  role = "member"; added.length = 0; web.mockReset(); web.mockImplementation(async (url) => (String(url) === "https://files.test/up" ? Response.json({ storageId: "s1" }) : image())); vi.stubGlobal("fetch", web);
  vi.mocked(cloud).mockImplementation((async (name: string, args: Record<string, unknown>) => {
    if (name === "teams.get") return { role };
    if (name === "assets.uploadUrl") return "https://files.test/up";
    if (name === "assets.add") { added.push(args); return `a${added.length}`; }
    throw new Error(`Not expected: ${name}`);
  }) as never);
});
afterEach(() => vi.unstubAllGlobals());

test("a picture is fetched once and becomes the team's upload", async () => {
  const size = png(300, 300).byteLength;
  expect(await get([at(1)])).toEqual([{ id: "a1", name: "picture-1.png", mime: "image/png", size }]);
  expect(added[0]).toMatchObject({ team: "team1", mime: "image/png", size });
});
test("five are refused, and so is anything that isn't a list of addresses", async () => {
  await expect(get([1, 2, 3, 4, 5].map(at))).rejects.toThrow("4 pictures at most");
  await expect(get("https://scontent.fbcdn.net/1.png")).rejects.toThrow();
  await expect(get([{ a: 1 }])).rejects.toThrow();
  expect(web).not.toHaveBeenCalled();
});
test("an address that isn't one of Meta's picture hosts is never asked", async () => {
  expect(await get(["https://evil.example/a.png", "http://127.0.0.1/a.png", "https://scontent.fbcdn.net.evil.example/a.png"])).toEqual([]);
  expect(web).not.toHaveBeenCalled();
});
test("a web page, a page that says it is a picture and a picture of 3 MB are left out, and the rest arrive", async () => {
  web.mockImplementation(async (url) => {
    const u = String(url);
    if (u === "https://files.test/up") return Response.json({ storageId: "s" });
    return u === at("html") ? new Response("<html>", { headers: { "content-type": "text/html" } }) : u === at("liar") ? image(new TextEncoder().encode("<html>")) : u === at("big") ? image(new Uint8Array(3 * 1024 * 1024).fill(1)) : image();
  });
  expect((await get([at("html"), at("liar"), at("big"), at("good")])).map((p) => p.id)).toEqual(["a1"]);
});
test("a Viewer and someone signed out are refused before anything is fetched", async () => {
  role = "viewer";
  await expect(get([at(1)])).rejects.toThrow("Viewers can’t start tests");
  await expect(get([at(1)], null)).rejects.toThrow();
  expect(web).not.toHaveBeenCalled();
});
