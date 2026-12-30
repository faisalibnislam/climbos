// Every font of the list is here as one file, with its license beside it.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { type Face, FONTS } from "@climbos/engine/brand";

vi.mock("server-only", () => ({}));
const folder = join(import.meta.dirname, "../../public/fonts"), served = Object.values(FONTS).filter((f) => f.file), files = (f: Face) => [f.file!, ...(f.bold ? [f.bold] : [])];
test("each font that climbOS serves has its file, small enough to go inside a page", () => {
  for (const f of served) for (const name of files(f)) { const file = readFileSync(join(folder, name)); expect(file.subarray(0, 4).toString(), f.name).toBe("wOF2"); expect(file.length, f.name).toBeLessThan(200_000); }
  expect(readdirSync(folder).filter((x) => x.endsWith(".woff2")).sort()).toEqual(served.flatMap(files).sort());
});
test("each one is named with its copyright and license", () => {
  const said = readFileSync(join(folder, "licenses.txt"), "utf8"); for (const f of served) expect(said, f.name).toMatch(new RegExp(`^${f.name}\\n.*Copyright`, "m"));
  expect(said).toContain("SIL OPEN FONT LICENSE Version 1.1"); expect(said).toContain("Apache License");
});
test("Poppins and Space Grotesk are there, and Poppins is loaded with its bold", async () => {
  const { fontFile } = await import("./report"), poppins = await fontFile("poppins"); expect(FONTS["space-grotesk"]!.name).toBe("Space Grotesk");
  expect(poppins).toMatchObject({ name: "Poppins", src: expect.stringMatching(/^data:font\/woff2;base64,d09GMg/), bold: expect.stringMatching(/^data:font\/woff2;base64,d09GMg/) }); expect(poppins!.bold).not.toBe(poppins!.src); expect((await fontFile("lora"))!.bold).toBeUndefined();
});
