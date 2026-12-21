// The runner's image is built from a whitelist: a folder the Dockerfile copies but the whitelist leaves out breaks the next deploy.
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

const read = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");

test("every folder the Dockerfile copies is let through by Dockerfile.dockerignore", () => {
  const copied = [...read("Dockerfile").matchAll(/^COPY\s+(?!--from)(.+)\s+\S+\s*$/gm)].flatMap((m) => m[1]!.trim().split(/\s+/));
  const allowed = read("Dockerfile.dockerignore").split("\n").map((l) => l.trim()).filter((l) => l.startsWith("!")).map((l) => l.slice(1));
  expect(copied).toContain("packages/errors");
  expect(copied.filter((path) => !allowed.includes(path))).toEqual([]);
});
