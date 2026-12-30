// The files of a team's own look: what a picture becomes before it is kept, which fonts are taken, and who is asked before anything is stored.
import sharp from "sharp";
import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const calls: [string, Any][] = [], sent: { url: string; type: string; body: Buffer }[] = [];
vi.mock("./cloud", async (original) => ({ ...(await original<object>()), cloud: async (name: string, args: Any) => { calls.push([name, args]); return name === "teams.logoUploadUrl" ? "https://store.invalid/up" : null; } }));
const { drawPicture, readFont, seen } = await import("./look-files"), { custom } = await import("./actions");
beforeEach(() => {
  calls.length = 0; sent.length = 0;
  vi.stubGlobal("fetch", async (url: string, o: { headers: Record<string, string>; body: Uint8Array }) => { if (!String(url).startsWith("https://store.invalid/")) throw new Error(`asked for ${url}`); sent.push({ url, type: o.headers["content-type"]!, body: Buffer.from(o.body) }); return Response.json({ storageId: "file1" }); });
});
const plain = (width: number, height: number) => sharp({ create: { width, height, channels: 4, background: "#ff0000" } });
const svg = (inside: string, more = 'width="300" height="100"') => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ${more}>${inside}</svg>`);
const size = async (b: Buffer) => { const m = await sharp(b).metadata(); return [m.format, m.width, m.height]; };
const dot = async (b: Buffer, left: number, top: number) => [...(await sharp(b).ensureAlpha().extract({ left, top, width: 1, height: 1 }).raw().toBuffer())];
const no = (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e.message);

describe("a picture", () => {
  test("becomes a PNG of at most 1200 pixels, and is never made larger", async () => {
    expect(await size(await drawPicture(await plain(3000, 1000).jpeg().toBuffer(), "wide"))).toEqual(["png", 1200, 400]); expect(await size(await drawPicture(await plain(100, 400).webp().toBuffer(), "square"))).toEqual(["png", 100, 400]);
  });
  test("a browser icon is 128 square, with nothing cut off", async () => {
    const icon = await drawPicture(await plain(400, 100).png().toBuffer(), "icon"); expect(await size(icon)).toEqual(["png", 128, 128]); expect([(await dot(icon, 64, 2))[3], await dot(icon, 64, 64)]).toEqual([0, [255, 0, 0, 255]]);
  });
  test("a drawing is drawn sharp, however small or large it says it is", async () => {
    const box = '<rect width="100%" height="100%" fill="#00ff00"/>';
    for (const more of ['width="30" height="10"', 'width="20000" height="6666.67"', 'viewBox="0 0 30 10"']) { const png = await drawPicture(svg(box, more), "wide"); expect((await size(png)).slice(0, 2), more).toEqual(["png", 1200]); expect(await dot(png, 600, 200)).toEqual([0, 255, 0, 255]); }
    expect(await size(await drawPicture(svg(box, 'width="20000" height="20000"'), "wide"))).toEqual(["png", 1200, 1200]);
  });
  test("nothing in a drawing runs, and nothing outside it is fetched", async () => {
    const png = await drawPicture(svg(`<script>document.documentElement.remove()</script><rect width="100%" height="100%" fill="#00ff00" onload="x()"/><a href="https://spy.invalid/a"><rect width="9" height="9" fill="#00ff00"/></a>`), "wide");
    expect(await dot(png, 600, 200)).toEqual([0, 255, 0, 255]); expect(png.includes("script")).toBe(false); expect(png.includes("spy")).toBe(false);
    for (const outside of ["https://spy.invalid/a.svg#a", `file://${process.cwd()}/public/a.svg#a`]) expect(await no(drawPicture(svg(`<use href="${outside}"/>`), "wide"))).toMatch(/Export the logo as PNG/);
    expect(sent).toEqual([]);
  });
  test("is refused in a sentence when it is too large or something else", async () => {
    const KIND = "Use a PNG, JPEG, WebP or SVG picture of at most 40 megapixels.";
    expect(await no(drawPicture(Buffer.alloc(3_000_001), "wide"))).toBe("Use a picture under 3 MB.");
    for (const bad of [Buffer.from("hello"), Buffer.alloc(0), Buffer.from("<html><svg/></html>"), await plain(9, 9).gif().toBuffer(), await plain(9, 9).tiff().toBuffer(), await plain(8000, 5001).png().toBuffer(), Buffer.from("1f8b0800", "hex"), svg("", 'width="0" height="0"')]) expect(await no(drawPicture(bad, "wide"))).toBe(KIND);
  });
});

describe("what an email has to know of a picture, since it can't look at it", () => {
  const word = (color: string) => svg(`<rect x="50" y="20" width="200" height="60" fill="${color}"/>`), of = async (raw: Buffer) => seen(await drawPicture(raw, "wide"));
  test("its size, and its color where it shows", async () => {
    expect(await of(word("#ffffff"))).toEqual({ width: 1200, height: 400, shade: "#ffffff" }); expect((await of(word("#112233"))).shade).toBe("#112233");
    // Half white and half black is neither.
    expect((await of(svg('<rect x="50" y="20" width="100" height="60" fill="#fff"/><rect x="150" y="20" width="100" height="60" fill="#000"/>'))).shade).toMatch(/^#(7|8)/);
  });
  test("no color for one that brings its own background, or that shows nothing", async () => {
    expect(await of(await plain(300, 100).jpeg().toBuffer())).toEqual({ width: 300, height: 100 }); expect(await of(svg(""))).toEqual({ width: 1200, height: 400 });
  });
});

describe("a font", () => {
  const starts = (hex: string) => Buffer.concat([Buffer.from(hex, "hex"), Buffer.alloc(100)]);
  test("is known by its first bytes, not its name", () => { expect(["774f4632", "774f4646", "00010000", "4f54544f"].map((h) => readFont(starts(h)))).toEqual(["font/woff2", "font/woff", "font/ttf", "font/otf"]); });
  test("anything else is refused, and so is one over 1 MB", () => {
    const why = (b: Buffer) => { try { readFont(b); return "ok"; } catch (e) { return (e as Error).message; } };
    for (const bad of [starts("74746366"), Buffer.from("<html>"), Buffer.alloc(0), Buffer.from("774f", "hex")]) expect(why(bad)).toBe("Use a WOFF2, WOFF, TTF or OTF font."); expect(why(Buffer.concat([starts("774f4632"), Buffer.alloc(1_000_000)]))).toBe("Use a font under 1 MB.");
  });
});

describe("saving", () => {
  const ask = { token: "t", request: new Request("https://climbos.test") } as never, team = "team1" as never, font = Buffer.concat([Buffer.from("wOF2"), Buffer.alloc(20)]).toString("base64");
  test("a picture is stored as a PNG and put in its place, and null takes it away", async () => {
    await custom["look.picture"](ask, { team, picture: "banner", file: (await plain(20, 10).jpeg().toBuffer()).toString("base64") });
    expect(sent.map((s) => s.type)).toEqual(["image/png"]); expect(calls).toEqual([["teams.logoUploadUrl", { token: "t", team }], ["looks.setPicture", { token: "t", team, picture: "banner", file: "file1", drawn: { width: 20, height: 10 } }]]);
    calls.length = 0; await custom["look.picture"](ask, { team, picture: "banner", file: null }); expect(calls).toEqual([["looks.setPicture", { token: "t", team, picture: "banner", file: null }]]);
    expect(await no(custom["look.picture"](ask, { team, picture: "logo" as never, file: "" }))).toBe("That picture has no place.");
  });
  test("the logo that is set the old way is measured too", async () => {
    await custom["logo.save"](ask, { team, picture: (await plain(20, 10).png().toBuffer()).toString("base64") }); expect(calls.at(-1)).toEqual(["teams.setLogo", { token: "t", team, logo: "file1", drawn: { width: 20, height: 10 } }]);
  });
  test("a font needs somebody to say that the team may use it", async () => {
    for (const may of [undefined, false, "true"]) expect(await no(custom["look.font"](ask, { team, part: "text", file: font, name: "Acme.woff2", may: may as never }))).toBe("Tick that your team may use this font first."); expect([calls, sent]).toEqual([[], []]);
    await custom["look.font"](ask, { team, part: "text", file: font, name: "Acme_Sans-Bold.v2.woff2", may: true }); expect(sent.map((s) => s.type)).toEqual(["font/woff2"]); expect(calls.at(-1)).toEqual(["looks.setFont", { token: "t", team, part: "text", font: { file: "file1", name: "Acme_Sans-Bold.v2" } }]);
    calls.length = 0; await custom["look.font"](ask, { team, part: "text", file: null }); expect(calls).toEqual([["looks.setFont", { token: "t", team, part: "text", font: null }]]);
  });
});
