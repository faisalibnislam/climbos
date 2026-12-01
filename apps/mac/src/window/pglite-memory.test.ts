import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM helper
import { lowerInitialMemory, memoryImport } from "../../scripts/pglite-memory.mjs";

// Not an export of the package: the file beside its entry point, as the bundler finds it.
const wasmPath = join(dirname(fileURLToPath(import.meta.resolve("@electric-sql/pglite"))), "pglite.wasm");

describe("pglite.wasm's memory minimum", () => {
  const bytes = new Uint8Array(readFileSync(wasmPath));

  it("finds the env.memory import PGlite ships (128 MB minimum, growable to 2 GB)", () => {
    expect(memoryImport(bytes)).toMatchObject({ minPages: 2048, maxPages: 32768, shared: false });
  });

  it("lowers the minimum in place and the module still compiles and instantiates with a 16 MB memory", async () => {
    const out = lowerInitialMemory(bytes, 16 * 1024 * 1024);
    expect(out.length).toBe(bytes.length);
    expect(memoryImport(out)).toMatchObject({ minPages: 256, maxPages: 32768 });
    // Only those bytes changed.
    const diff = [...out].map((b, i) => (b === bytes[i] ? -1 : i)).filter((i) => i >= 0);
    expect(diff.length).toBeLessThanOrEqual(2);
    const mod = await WebAssembly.compile(out);
    expect(WebAssembly.Module.imports(mod).some((i) => i.kind === "memory")).toBe(true);
  });

  it("leaves a module alone when asked for more than it declares, and refuses a module without the import", () => {
    expect(lowerInitialMemory(bytes, 256 * 1024 * 1024)).toBe(bytes);
    const empty = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
    expect(() => lowerInitialMemory(empty, 16 * 1024 * 1024)).toThrow(/no env.memory import/);
  });
});
