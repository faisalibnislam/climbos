// Every font of the list is here as one file, with its license beside it.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { FONTS } from "@climbos/engine/brand";

const folder = join(import.meta.dirname, "../../public/fonts"), served = Object.values(FONTS).filter((f) => f.file);
test("each font that climbOS serves has its file, small enough to go inside a page", () => {
  for (const f of served) { const file = readFileSync(join(folder, f.file!)); expect(file.subarray(0, 4).toString(), f.name).toBe("wOF2"); expect(file.length, f.name).toBeLessThan(200_000); }
  expect(readdirSync(folder).filter((x) => x.endsWith(".woff2")).sort()).toEqual(served.map((f) => f.file).sort());
});
test("each one is named with its copyright and license", () => {
  const said = readFileSync(join(folder, "licenses.txt"), "utf8"); for (const f of served) expect(said, f.name).toMatch(new RegExp(`^${f.name}\\n.*Copyright`, "m"));
  expect(said).toContain("SIL OPEN FONT LICENSE Version 1.1"); expect(said).toContain("Apache License");
});
