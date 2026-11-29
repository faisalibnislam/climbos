import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SCALAR_VERSION } from "./scalar-version";

describe("SCALAR_VERSION", () => {
  it("matches the installed @scalar/api-reference", () => {
    const pkg = JSON.parse(readFileSync(join(__dirname, "../../../../node_modules/@scalar/api-reference/package.json"), "utf8")) as { version: string };
    expect(SCALAR_VERSION).toBe(pkg.version);
    const app = JSON.parse(readFileSync(join(__dirname, "../../../../package.json"), "utf8")) as { dependencies: Record<string, string> };
    expect(app.dependencies["@scalar/api-reference"]).toBe(SCALAR_VERSION);
  });
});
