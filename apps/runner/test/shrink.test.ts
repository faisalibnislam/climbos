// Large pictures made smaller before a page is drawn: what a visitor sees stays the same, and nothing smaller is touched.
import type { Subject } from "@climbos/engine";
import sharp, { type Color, type Sharp } from "sharp";
import { describe, expect, test } from "vitest";
import { shrunk } from "../src/shrink.ts";
import { subjectFiles } from "../src/subject.ts";

const of = async (s: Sharp) => new Uint8Array(await s.toBuffer());
const flat = (width: number, height: number, background: Color = "#07c") => sharp({ create: { width, height, channels: typeof background === "string" ? 3 : 4, background } });
const size = async (bytes: Uint8Array) => { const { format, width, height, orientation, pages } = await sharp(bytes).metadata(); return { format, width, height, orientation, pages }; };
/** Two frames, red then blue. */
const moving = async (width: number, height: number, as: "gif" | "webp") => of(sharp(await Promise.all(["#f00", "#00f"].map((c) => flat(width, height, c).png().toBuffer())), { join: { animated: true } })[as]({}));

describe("shrinking a picture", () => {
  test("a wide one becomes 2560 pixels wide in its own format, its height following", async () => {
    expect(await size(await shrunk(await of(flat(6000, 4000).jpeg())))).toMatchObject({ format: "jpeg", width: 2560, height: 1707 });
    expect(await size(await shrunk(await of(flat(5120, 1000).webp())))).toMatchObject({ format: "webp", width: 2560, height: 500 });
  });

  test("a see-through one stays see-through", async () => {
    const small = await shrunk(await of(flat(5120, 1000, { r: 255, g: 0, b: 0, alpha: 0.5 }).png()));
    expect(await size(small)).toMatchObject({ format: "png", width: 2560, height: 500 });
    expect((await sharp(small).ensureAlpha().raw().toBuffer())[3]).toBeCloseTo(128, -1);
  });

  test("an upright phone photo stored lying down comes out upright, and is measured as it is seen", async () => {
    const photo = async (w: number, h: number) => of(sharp(await of(flat(w, h, "#f00").composite([{ input: await flat(Math.round(w / 4), h, "#00f").png().toBuffer(), left: 0, top: 0 }]).png())).jpeg().withMetadata({ orientation: 6 }));
    const small = await shrunk(await photo(4000, 3000));
    expect(await size(small)).toMatchObject({ width: 2560, height: 3413, orientation: undefined });
    // What was on the left is now on top.
    const { data, info } = await sharp(small).raw().toBuffer({ resolveWithObject: true });
    expect(data[2]! > data[0]! && data[(info.height - 1) * info.width * info.channels]! > 128).toBe(true);
    // 3000 wide as stored but 2000 as seen, so it stays.
    const narrow = await photo(3000, 2000);
    expect(await shrunk(narrow)).toBe(narrow);
  });

  test("what is small enough, moves, is too large to open or is no picture stays as it was", async () => {
    const tall = await of(flat(2560, 12_000).png()), gif = await moving(2600, 60, "gif"), webp = await moving(2600, 60, "webp");
    const lying = Buffer.from(await of(flat(5000, 100).png())); lying.writeUInt32BE(30_000, 20);
    const svg = new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" width="6000" height="100"/>`), cut = (await of(flat(6000, 100).png())).slice(0, 60);
    for (const same of [tall, gif, webp, new Uint8Array(lying), svg, cut, new Uint8Array(0)]) expect(await shrunk(same)).toBe(same);
  });
});

describe("a test's pictures", () => {
  const file = (name: string) => ({ name, mime: "image/jpeg", size: 1, asset: name }), subject = (type: Subject["type"], fields: Record<string, string> = {}): Subject => ({ type, title: "T", files: [file("a.jpg")], fields });
  test("are shrunk for a page, a post, a profile and a prototype, and never for a banner or an email", async () => {
    const wide = await of(flat(5120, 2560).jpeg()), get = async () => wide;
    for (const type of ["page", "socialAd", "socialPost", "profile", "prototype"] as const) expect(await size((await subjectFiles(subject(type), get))[0]!.bytes), type).toMatchObject({ width: 2560, height: 1280 });
    expect((await subjectFiles(subject("banner", { sizes: "5120x2560" }), get))[0]!.bytes).toEqual(wide);
    expect((await subjectFiles(subject("newsletter"), get))[0]!.bytes).toEqual(wide);
  });

  test("a post's picture past its own limit is still refused, not made to fit", async () => {
    const wide = await of(flat(9000, 100).jpeg());
    await expect(subjectFiles(subject("socialAd"), async () => wide)).rejects.toThrow("couldn’t be shown");
    expect(await size((await subjectFiles(subject("page"), async () => wide))[0]!.bytes)).toMatchObject({ width: 2560, height: 28 });
  });
});
