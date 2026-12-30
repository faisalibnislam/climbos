// A finished review by the Design council as a file and as a shared link, through the same code as the critics'. The backend is stood in for.
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { CouncilReview } from "@climbos/engine/council-parts";
vi.mock("server-only", () => ({}));
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const review: CouncilReview = {
  title: "shop.example", ask: { kind: "page", url: "https://shop.example/", about: { who: "Walkers", task: "Buy" }, freedom: "keep", background: "Secret brief" }, members: ["ui", "web", "product"], date: 1,
  material: { title: "Jackets", url: "https://shop.example/", text: "Warm", shots: [{ id: "S1", device: "desktop", width: 1280, height: 800, at: "top" }], rivals: [{ id: "R1", url: "https://rival.example/", title: "Rival", text: "" }] },
  takes: (["ui", "web", "product"] as const).map((member) => ({ member, verdict: "Nearly there.", points: [{ kind: "change", rank: "hinders", title: `Name the button, says ${member}`, seen: "s", matters: "m", do: "Name it", check: "c", shot: "S1", spot: { x: 0.1, y: 0.1, w: 0.2, h: 0.1 }, quote: "", taste: false }] })),
  advice: { verdict: "revise", do_first: "Name what the button opens", why: "w", ranked: ["ui 1", "web 1", "product 1"], disagreements: [], agree: [], open: [], bolder: [] }, clash: null, replies: [],
};
const LINK = "s".repeat(32), db = { brand: null as Any | null, status: "done", shared: true, locked: false, download: true, asked: [] as [string, Any][] }, there = (a: Any) => db.shared && a.share === LINK;
const fake: Record<string, (a: Any) => unknown> = {
  "council.get": () => ({ title: review.title, status: db.status, review, shots: ["S1", "R1"] }), "council.image": (a) => `https://store.invalid/${a.name}`, "shares.brand": () => db.brand, "shares.view": () => null, "shares.image": () => null, "desk.view": () => null,
  "reviews.view": (a) => (!there(a) ? null : db.locked ? { locked: true, brand: db.brand } : { panel: "council", title: review.title, review, shots: ["S1", "R1"], brand: db.brand, download: db.download }), "reviews.sharedImage": (a) => (there(a) && a.name === "S1" ? "https://store.invalid/S1" : null),
  "links.file": () => ({ url: null }), "links.makeFile": () => "https://store.invalid/up", "links.keepFile": () => null, "links.enter": () => ({ ok: false, why: "wrong" }),
};
vi.mock("./cloud", () => { class CloudError extends Error { constructor(public code: string, message: string) { super(message); } } return { CloudError, env: () => "http://runner.invalid", site: () => "https://climbos.test", cloud: async (fn: string, args: Any) => { db.asked.push([fn, args]); return structuredClone(await fake[fn]!(args)); } }; });
vi.mock("./session", async () => ({ token: async () => "t", ipOf: () => "1.1.1.1" }));
const printed: string[] = [];
beforeEach(() => { Object.assign(db, { brand: null, status: "done", shared: true, locked: false, download: true, asked: [] }); printed.length = 0; vi.stubGlobal("fetch", async (url: string, o: Any = {}) => { if (url === "http://runner.invalid/pdf") { printed.push(String(o.body)); return new Response("%PDF", { headers: { "content-type": "application/pdf" } }); } if (url === "https://store.invalid/up") return Response.json({ storageId: "f" }); return new Response("pic", { headers: { "content-type": "image/jpeg" } }); }); });
const file = await import("../app/api/council/[id]/route"), image = await import("../app/api/council/[id]/[name]/route"), shared = await import("../app/r/[share]/[[...image]]/route");
const get = (q: string) => file.GET(new Request(`https://climbos.test/api/council/r1?${q}`), { params: Promise.resolve({ id: "r1" }) }), open = (img?: string[], share = LINK) => shared.GET(new Request("https://climbos.test/r/x"), { params: Promise.resolve({ share, ...(img ? { image: img } : {}) }) }), pic = (name: string, q = "team=t1") => image.GET(new Request(`https://climbos.test/api/council/r1/${name}?${q}`), { params: Promise.resolve({ id: "r1", name }) });

describe("as a file", () => {
  test("has everything inside it, with the members' faces and pins on the pictures, and says that they are simulated", async () => {
    const r = await get("team=t1&format=html"), text = await r.text(); expect(r.headers.get("content-disposition")).toContain("shop.example-review.html"); expect(text).toContain("Name what the button opens"); expect(text).toContain("data:image/jpeg;base64,"); expect(text).toContain("data:image/webp;base64,"); expect(text).toContain("dc-pin"); expect(text).toMatch(/simulated/i); expect(text).not.toContain("store.invalid"); expect(text).not.toContain("Secret brief"); expect(db.asked.some(([fn, a]) => fn === "council.image" && a.name === "R1")).toBe(false);
  });
  test("as a PDF it is printed by the runner", async () => { const r = await get("team=t1&format=pdf"); expect(r.headers.get("content-type")).toBe("application/pdf"); expect(printed).toHaveLength(1); });
  test("one that isn't done has none, and nobody without a team gets one", async () => { db.status = "working"; expect((await get("team=t1&format=html")).status).toBe(400); expect((await get("format=html")).status).toBe(401); });
  test("a picture goes to the team, a rival's too, and what somebody sent before it was drawn again to nobody", async () => { expect([(await pic("S1")).status, (await pic("R1")).status, (await pic("U1")).status, (await pic("S1", "")).status]).toEqual([200, 200, 404, 401]); });
});
describe("as a link", () => {
  test("opens at the same address as a report, with its pictures from there, the same safe headers and the PDF", async () => {
    const r = await open(), text = await r.text(); expect(r.status).toBe(200); expect(text).toContain("Name what the button opens"); expect(text).toContain(`/r/${LINK}/S1`); expect(text).not.toContain(`/r/${LINK}/R1`); expect(text).toContain(`/r/${LINK}/report.pdf`); expect(text).not.toContain("Secret brief"); expect(r.headers.get("content-security-policy")).toContain("default-src 'none'"); expect(r.headers.get("x-robots-tag")).toContain("noindex"); expect([(await open(["S1"])).status, (await open(["R1"])).status]).toEqual([200, 404]);
    const pdf = await open(["report.pdf"]); expect(pdf.headers.get("content-type")).toBe("application/pdf"); expect(printed[0]).toContain("data:image/jpeg;base64,"); expect(printed[0]).toContain("Name what the button opens");
  });
  test("without downloads there is no PDF, and before the password nothing is told of what it is", async () => { db.download = false; expect(await (await open()).text()).not.toContain("report.pdf"); expect((await open(["report.pdf"])).status).toBe(404); db.locked = true; const text = await (await open()).text(); expect(text).toContain("This page needs a password"); expect(text).not.toMatch(/shop\.example|council/i); expect((await open(["report.pdf"])).status).toBe(303); });
  test("a team's own look names neither climbOS nor Claude", async () => { db.brand = { company: "Agency", color: "#123456", website: "", footer: "", logo: null }; const text = await (await open()).text(); expect(text).toContain("Agency"); expect(text).not.toMatch(/climbos|claude/i); });
  test("turned off, nothing is there", async () => { db.shared = false; expect([(await open()).status, (await open(["S1"])).status]).toEqual([404, 404]); });
});
