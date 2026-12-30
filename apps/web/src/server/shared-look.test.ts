// A team's own look on what it shares: its files as they travel inside a page, and what a shared link says of it to a browser and to a chat app. The backend and the store of files are stood in for.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanLook, type Run, usualLook } from "@climbos/engine";

vi.mock("server-only", () => ({}));
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const { run } = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run };
const db = { brand: null as Any | null, asked: [] as [string, Any][], study: false }, files: Record<string, Buffer> = {}, share = "s".repeat(32);
const stored = { ...run, uuid: "r1", kind: "test", status: "finished", parts: null, hidesNames: false, fromAd: false, study: null, words: null, body: "x" };
const fake: Record<string, (a: Any) => unknown> = {
  "shares.view": () => (db.study ? { brand: db.brand, study: { uuid: "s1", host: "larkmoor.example", project: null, createdAt: 1, weight: "equal", matching: null, parts: [{ uuid: "r1", name: "Students", set: "students" }] } } : { ...stored, brand: db.brand }), "shares.part": () => stored, "reviews.view": () => null, "desk.view": () => null,
  "shares.picture": (a) => db.brand?.pictures?.[a.picture] ?? null, "shares.image": () => "https://store.invalid/shot",
};
vi.mock("./cloud", () => { class CloudError extends Error { constructor(public code: string, message: string) { super(message); } } return { CloudError, env: () => "http://x.invalid", site: () => "https://climbos.test", cloud: async (fn: string, args: Any) => { db.asked.push([fn, args]); return structuredClone(await fake[fn]!(args)); } }; });
vi.mock("./tests", () => ({ assemble: () => run, teamOf: async () => "t" })); vi.mock("./faces", () => ({ faceFile: async () => null }));

const plain = { company: "Airly & Co", color: "#ffe066", website: "airly.example", footer: "", logo: null, look: null, pictures: {}, drawn: {}, fonts: {} }, look = (part: unknown) => cleanLook(part, usualLook(plain.color));
const { brandOf, fontFile } = await import("./report"), route = await import("../app/r/[share]/[[...image]]/route");
const open = (image?: string[], host?: string) => route.GET(new Request("https://climbos.test/r/x", host ? { headers: { "x-report-host": host } } : {}), { params: Promise.resolve({ share, ...(image ? { image } : {}) }) });
let folder = "";
beforeEach(async () => {
  Object.assign(db, { brand: null, asked: [], study: false }); folder = await mkdtemp(path.join(tmpdir(), "look-")); vi.spyOn(process, "cwd").mockReturnValue(folder);
  files.wide = await sharp({ create: { width: 1200, height: 200, channels: 4, background: "#00000000" } }).composite([{ input: await sharp({ create: { width: 900, height: 120, channels: 4, background: "#102030" } }).png().toBuffer(), left: 150, top: 40 }]).png().toBuffer();
  files.banner = await sharp({ create: { width: 1200, height: 300, channels: 3, background: "#aa3300" } }).png().toBuffer(); files.own = Buffer.from("wOF2 a font");
  vi.stubGlobal("fetch", async (url: string) => { const f = files[String(url).split("/").at(-1)!]; return f ? new Response(new Uint8Array(f), { headers: { "content-type": "font/woff2" } }) : new Response(null, { status: 404 }); });
});
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllGlobals(); await rm(folder, { recursive: true, force: true }); });
const at = (name: string) => `https://store.invalid/${name}`;

describe("the files of a look", () => {
  test("without a look a page gets what it always got", async () => { files.logo = Buffer.from("as it is"); expect(await brandOf({ ...plain, logo: at("logo") } as never)).toEqual({ company: "Airly & Co", color: "#ffe066", website: "airly.example", footer: "", logo: `data:image/png;base64,${Buffer.from("as it is").toString("base64")}` }); });
  test("a logo for dark backgrounds comes along, also when nothing else was changed", async () => { const b = (await brandOf({ ...plain, logo: at("wide"), look: look({}), pictures: { wide: at("wide"), wideDark: at("banner") } } as never))!; expect(Object.keys(b.logos!).sort()).toEqual(["wide", "wideDark"]); expect(b.look).toBeTruthy(); });
  test("a logo comes no larger than it is shown, and is measured when nobody did", async () => {
    const b = (await brandOf({ ...plain, look: look({ logo: { height: 60 } }), pictures: { wide: at("wide"), square: at("banner"), banner: at("banner") } } as never))!;
    expect(Object.keys(b.logos!)).toEqual(["wide"]); const m = /^data:image\/webp;base64,(.+)$/.exec(b.logos!.wide!)!; expect(await sharp(Buffer.from(m[1]!, "base64")).metadata()).toMatchObject({ width: 1080, height: 180 }); expect(b.drawn!.wide).toEqual({ width: 1200, height: 200, shade: expect.stringMatching(/^#1020[23]/) });
  });
  test("the banner comes when the header shows it, and a picture that is gone is left out", async () => { const b = (await brandOf({ ...plain, look: look({ header: "banner", logo: { show: "square" } }), pictures: { banner: at("banner"), square: at("gone") } } as never))!; expect(Object.keys(b.logos!)).toEqual(["banner"]); });
  test("a font of the list is read from the web app's own files, and a missing one is left out", async () => {
    await mkdir(path.join(folder, "public/fonts"), { recursive: true }); await writeFile(path.join(folder, "public/fonts/lora.woff2"), "wOF2 lora"); const data = `data:font/woff2;base64,${Buffer.from("wOF2 lora").toString("base64")}`;
    expect(await fontFile("lora")).toEqual({ name: "Lora", src: data }); for (const id of ["bitter", "georgia", "usual", "own", "../../package", "__proto__"]) expect(await fontFile(id)).toBeUndefined();
    expect((await brandOf({ ...plain, look: look({ heading: "lora", text: "bitter" }) } as never))!.fonts).toEqual({ heading: { name: "Lora", src: data } });
  });
  test("a team's own font keeps its name and its type", async () => { expect((await brandOf({ ...plain, look: look({ text: "own" }), fonts: { text: { url: at("own"), name: "Acme" } } } as never))!.fonts).toEqual({ text: { name: "Acme", src: `data:font/woff2;base64,${files.own!.toString("base64")}` } }); });
});

describe("a shared link", () => {
  const rules = async (r: Response) => { const text = await r.text(); return { text, header: r.headers.get("content-security-policy")!, meta: /http-equiv="?Content-Security-Policy"? content="([^"]*)"/.exec(text)![1]! }; };
  test("without a look has the rules and the head it always had", async () => {
    db.brand = plain;
    for (const study of [false, true]) { db.study = study; const { text, header, meta } = await rules(await open()); expect(header).toBe("default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"); expect(meta).not.toContain("font-src"); expect(text).not.toMatch(/rel="icon"|og:/); }
  });
  test("may load a font only when it carries one", async () => {
    db.brand = { ...plain, look: look({ heading: "own" }), fonts: { heading: { url: at("own"), name: "Acme" } } };
    for (const study of [false, true]) { db.study = study; const { header, meta } = await rules(await open()); expect(header).toContain("; font-src data:"); expect(meta).toContain("; font-src data:"); }
    db.brand = { ...plain, look: look({ heading: "lora" }) }; expect((await rules(await open())).header).not.toContain("font-src");
  });
  test("has the team's icon and preview picture at its own address, on the team's host too", async () => {
    db.brand = { ...plain, look: look({ corners: 4 }), pictures: { icon: at("wide"), preview: at("banner") } };
    for (const study of [false, true]) { db.study = study; const { text, meta } = await rules(await open()); expect(text).toContain(`<link rel="icon" href="/r/${share}/icon.png">`); expect(text).toContain(`<meta property="og:image" content="https://climbos.test/r/${share}/preview.png">`); expect(meta).toContain("img-src 'self' data:"); }
    db.study = false; const { text } = await rules(await open(undefined, "reports.airly.example")); expect(text).toContain(`href="/${share}/icon.png"`); expect(text).toContain(`content="https://reports.airly.example/${share}/preview.png"`);
  });
  test("a combined report has the icon of a team that set nothing else", async () => { db.brand = { ...plain, pictures: { icon: at("wide"), preview: at("banner") } }; db.study = true; try { const { text } = await rules(await open()); expect(text).toContain("/icon.png"); expect(text).toContain("/preview.png"); } finally { db.study = false; } });
  test("a team that only set an icon has it, and the rest is today's page", async () => { db.brand = { ...plain, pictures: { icon: at("wide") } }; const { text } = await rules(await open()); expect(text).toContain("/icon.png"); expect(text).not.toContain("br-bar"); });
  test("serves both pictures without reading the report, and nothing when there are none", async () => {
    db.brand = { ...plain, pictures: { icon: at("wide"), preview: at("banner") } };
    for (const name of ["icon", "preview"]) { db.asked = []; const r = await open([`${name}.png`], "reports.airly.example"); expect([r.status, r.headers.get("content-type"), r.headers.get("x-content-type-options")]).toEqual([200, "image/png", "nosniff"]); expect(db.asked).toEqual([["shares.picture", { share, host: "reports.airly.example", picture: name }]]); }
    db.brand = plain; expect((await open(["preview.png"])).status).toBe(404);
  });
});
