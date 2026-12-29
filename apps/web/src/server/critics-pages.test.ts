// A finished review as a file and as a shared link. The backend is stood in for.
import { beforeEach, describe, expect, test, vi } from "vitest";
vi.mock("server-only", () => ({}));
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const take = (critic: string) => ({ critic, body: JSON.stringify({ critic, verdict: "Clear.", first: "Name the reader.", points: [{ kind: "change", title: "Say who it is for", why: "w", do: "d", quote: "Warm", screen: "S1" }] }) });
const done = { title: "shop.example", kind: "page", createdAt: 1, seats: ["copy", "offer"], ask: JSON.stringify({ kind: "page", url: "https://shop.example/" }), material: JSON.stringify({ title: "Jackets", text: "Warm", shots: [{ id: "S1", device: "desktop", at: "top" }] }), advice: JSON.stringify({ do_first: "Name the reader first", why: "w", rests_on: ["copy 1"], next: [], disagreements: [], agree: [], watch: "" }), takes: [take("copy"), take("offer")], shots: ["S1"], status: "done", compared: null, replies: [] as string[] };
const db = { brand: null as Any | null, status: "done", asked: [] as string[], shared: true };
const fake: Record<string, (a: Any) => unknown> = {
  "reviews.get": () => ({ ...done, status: db.status }), "reviews.image": () => "https://store.invalid/S1", "shares.brand": () => db.brand, "shares.view": () => null, "shares.image": () => null,
  "reviews.view": (a) => (db.shared && a.share === "s".repeat(32) ? { ...done, brand: db.brand } : null), "desk.view": () => null, "reviews.sharedImage": (a) => (db.shared && a.name === "S1" ? "https://store.invalid/S1" : null),
};
vi.mock("./cloud", () => { class CloudError extends Error { constructor(public code: string, message: string) { super(message); } } return { CloudError, env: () => "http://x.invalid", site: () => "https://climbos.test", cloud: async (fn: string, args: Any) => { db.asked.push(fn); return structuredClone(await fake[fn]!(args)); } }; });
vi.mock("./session", async () => ({ token: async () => "t" }));
beforeEach(() => { Object.assign(db, { brand: null, status: "done", asked: [], shared: true }); vi.stubGlobal("fetch", async () => new Response("pic", { headers: { "content-type": "image/jpeg" } })); });
const file = await import("../app/api/critics/[id]/route"), image = await import("../app/api/critics/[id]/[name]/route"), shared = await import("../app/r/[share]/[[...image]]/route");
const get = (q: string) => file.GET(new Request(`https://climbos.test/api/critics/r1?${q}`), { params: Promise.resolve({ id: "r1" }) }), open = (img?: string[], share = "s".repeat(32)) => shared.GET(new Request("https://climbos.test/r/x"), { params: Promise.resolve({ share, ...(img ? { image: img } : {}) }) });

describe("as a file", () => {
  test("the web page has everything inside it, and a printed one is for the Mac app to print", async () => {
    const r = await get("team=t1&format=html"), text = await r.text();
    expect(r.headers.get("content-disposition")).toContain("shop.example-review.html"); expect(text).toContain("Name the reader first"); expect(text).toContain("data:image/jpeg;base64,"); expect(text).not.toContain("store.invalid");
    expect((await get("team=t1&format=pdf&print")).headers.get("content-type")).toContain("text/html");
  });
  test("one that isn't done has no file, and nobody without a team gets one", async () => { db.status = "working"; expect((await get("team=t1&format=html")).status).toBe(400); expect((await get("format=html")).status).toBe(401); });
  test("a screen goes to the team", async () => { const r = await image.GET(new Request("https://climbos.test/api/critics/r1/S1?team=t1"), { params: Promise.resolve({ id: "r1", name: "S1" }) }); expect([r.status, r.headers.get("content-type")]).toEqual([200, "image/jpeg"]); });
});
describe("what came after the advice", () => {
  const more = { advice: JSON.stringify({ ...JSON.parse(done.advice), disagreements: [{ topic: "The price", first: { critic: "copy", says: "Late" }, second: { critic: "offer", says: "Early" }, settles: "" }] }), replies: ['{"about":0,"critic":"copy","moved":true,"says":"Early, then."}', "null"], compared: JSON.stringify({ uuid: "r0", title: "First", date: 1, points: [{ ref: "copy 1", title: "Old point", quote: "", now: "fixed" }], fresh: [] }) }, was = { ...done };
  test("replies and the comparison are in the file and in the link; marks, questions and notes are in neither", async () => {
    Object.assign(done, more, { marks: { "copy 1": { as: "done", note: "Secret note", by: "Ann", at: 1 } }, questions: [{ id: "q", critic: "copy", point: null, question: "Secret question", answer: "Secret answer", by: "Ann", at: 1 }], before: '{"closed":[{"title":"Secret closed"}]}' });
    try { for (const text of [await (await get("team=t1&format=html")).text(), await (await open()).text()]) { expect(text).toContain("Tess changed their mind"); expect(text).toContain("Early, then."); expect(text).toContain("Old point"); expect(text).not.toMatch(/Secret/); } } finally { for (const k of Object.keys(done)) if (!(k in was)) delete (done as Any)[k]; Object.assign(done, was); }
  });
});
describe("as a link", () => {
  test("it opens at the same address as a report, with its screens from there and the same safe headers", async () => {
    const r = await open(), text = await r.text();
    expect(r.status).toBe(200); expect(text).toContain("Name the reader first"); expect(text).toContain(`/r/${"s".repeat(32)}/S1`); expect(r.headers.get("content-security-policy")).toContain("default-src 'none'"); expect(r.headers.get("x-robots-tag")).toContain("noindex");
    expect((await open(["S1"])).status).toBe(200); expect((await open(["S9"])).status).toBe(404);
  });
  test("a team's own look names neither climbOS nor Claude", async () => { db.brand = { company: "Agency", color: "#123456", website: "", footer: "", logo: null }; const text = await (await open()).text(); expect(text).toContain("Agency"); expect(text).not.toMatch(/climbos|claude/i); });
  test("turned off, nothing is there", async () => { db.shared = false; expect((await open()).status).toBe(404); expect((await open(["S1"])).status).toBe(404); });
});
