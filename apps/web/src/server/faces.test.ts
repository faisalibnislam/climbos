// Visitors' pictures come from climbOS's own address, and a store that stumbles is asked again.
import { beforeEach, expect, test, vi } from "vitest";
vi.mock("server-only", () => ({}));
const { GET } = await import("@/app/faces/[size]/[file]/route"), { faceFile } = await import("./faces");
const asked: string[] = []; let answers: (() => Response | Promise<Response>)[] = [];
beforeEach(() => { asked.length = 0; answers = []; vi.stubGlobal("fetch", async (url: string) => { asked.push(String(url)); const next = answers.shift(); if (!next) throw new Error("offline"); return next(); }); });
const picture = () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/webp" } }), off = () => { throw new Error("offline"); };
const get = (size: string, file: string) => GET(new Request("https://climbos.app/"), { params: Promise.resolve({ size, file }) });

test("a picture is passed on and may be kept for good", async () => {
  answers = [picture]; const r = await get("128", "05912.webp");
  expect(r.status).toBe(200); expect(r.headers.get("content-type")).toBe("image/webp"); expect(r.headers.get("cache-control")).toBe("public, max-age=31536000, immutable"); expect(new Uint8Array(await r.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  expect(asked).toEqual(["https://avatars.climbos.app/128/05912.webp"]);
});
test("a store that stumbles is asked again, and a failure is never kept", async () => {
  answers = [off, () => new Response(null, { status: 503 }), picture]; expect((await get("512", "00248.webp")).status).toBe(200); expect(asked).toHaveLength(3);
  answers = [off, off, off]; const r = await get("512", "00248.webp"); expect(r.status).toBe(502); expect(r.headers.get("cache-control")).toBe("no-store");
});
test("only pictures climbOS has are asked for", async () => {
  for (const [size, file] of [["64", "05912.webp"], ["128", "5912.webp"], ["128", "99999.webp"], ["128", "05912.png"], ["128", "..%2f05912.webp"]] as const) expect((await get(size, file)).status, `${size}/${file}`).toBe(404);
  expect(asked).toEqual([]);
});
test("a report gets its pictures the same way", async () => { answers = [off, picture]; expect((await faceFile("05912", 128))?.byteLength).toBe(3); answers = []; expect(await faceFile("05912", 128)).toBeNull(); });
